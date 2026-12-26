import catalogue from "../../../../web/src/production/models/catalogue.json" with { type: "json" };
import { checkRoles, NotSent, type Order } from "../provider.ts";

type Setting = { options?: string[]; usual?: string | number | boolean };

/** What a file can be used as. Everything else a model accepts is a plain setting. */
const MEDIA = /^(start_image|end_image|(image|video|audio)_references)$/;
const LONGEST_SECONDS = 60;

/**
 * The CLI's arguments for a recipe. `params` holds the model's own settings by the names it gives them,
 * besides `roles`, which says what each reference is for.
 *
 * The CLI uploads a file for any media setting that holds a path. So a file only gets here as a checked asset,
 * through `references`, and a setting has to be one the catalogue lists for this model, with a value it allows.
 * The catalogue has no setting that makes several things at once.
 */
export function orderArgs(order: Order, uploads: ReadonlyMap<string, string>): string[] {
  const { recipe, references } = order;
  checkOrder(order);
  const accepts = settingsOf(recipe.model);
  const args = [recipe.model, "--prompt", recipe.prompt];
  for (const [name, value] of Object.entries(recipe.params)) {
    if (name === "roles") continue;
    const setting = accepts.get(name);
    if (!setting || MEDIA.test(name) || !isAllowed(name, value, setting)) throw new NotSent(`This recipe has a setting ALM doesn't send: ${name}.`);
    args.push(`--${name}`, String(value));
  }
  for (const { assetId, role } of references) {
    const upload = uploads.get(assetId);
    if (!upload || !MEDIA.test(role) || !accepts.has(role)) throw new NotSent(`${recipe.model} can't use a file as ${role}.`);
    args.push(`--${role}`, upload);
  }
  return args;
}

function settingsOf(model: string): Map<string, Setting> {
  const entry = catalogue.find(({ id }) => id === model);
  if (!entry) throw new NotSent(`ALM doesn't know the model ${model}. Choose another one.`);
  return new Map(Object.entries(entry.accepts));
}

function isAllowed(name: string, value: unknown, { options, usual }: Setting): boolean {
  if (options) return (typeof value === "string" || typeof value === "number") && options.includes(String(value));
  if (name === "duration") return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= LONGEST_SECONDS;
  if (name === "aspect_ratio") return typeof value === "string" && /^(auto|\d{1,2}:\d{1,2})$/.test(value);
  if (name === "voice_id") return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
  return typeof usual === "boolean" && typeof value === "boolean";
}

/**
 * What can be said about an order without its files, so that nothing is uploaded for one that can't go.
 *
 * The CLI reads a file for a value that starts with @, and another flag for one that starts with a dash. ALM writes every
 * prompt another way before it is priced, so one that still starts like that was never seen the way it would go out.
 */
export function checkOrder(order: Order): void {
  checkRoles(order);
  if (/^[@-]/.test(order.recipe.prompt)) throw new NotSent("This prompt starts with a sign that Higgsfield reads as a file or a setting. Ask for a new price.");
}
