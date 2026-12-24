import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
// The whole of zod. With `zod/mini` json-render can't read the props: `jsonSchema()` throws, and every prop is `unknown`.
import { z } from "zod";

const id = z.string().min(1);

/**
 * Every card Splicey can put in an answer. He names things by their id and the page looks them up, so no card has a
 * place for a price, a provider's terms or a status that he could make up.
 */
export const catalog = defineCatalog(schema, {
  components: {
    TakeComparison: {
      props: z.object({ shotId: id, takeIds: z.array(id).min(1), caption: z.string().optional() }),
      slots: [],
      description: "Takes of one shot side by side, to pick from. At most four.",
    },
    CostQuote: {
      props: z.object({ quoteId: id, summary: z.string().optional() }),
      slots: [],
      description: "A price ALM already has, by the id of the quote job or of the approval that was asked for. ALM shows the number. Leave numbers and money out of summary.",
    },
    PitchDiff: {
      props: z.object({ sceneId: id.optional(), title: z.string().optional(), before: z.string(), after: z.string(), summary: z.string().optional() }),
      slots: [],
      description: "The words as they are, and as you would have them. It changes nothing by itself.",
    },
    CharacterCard: {
      props: z.object({ castId: id, note: z.string().optional() }),
      slots: [],
      description: "Somebody in the cast, with their picture and voice.",
    },
    ConnectProvider: {
      props: z.object({ providerId: id, reason: z.string().optional() }),
      slots: [],
      description: "A provider that has to be connected first. The card leads to Settings. Never ask for a key or a password.",
    },
  },
  actions: {},
});

export const components = catalog.data.components;
export type CardName = keyof typeof components;
export type CardProps<K extends CardName> = z.infer<(typeof components)[K]["props"]>;

const isCardName = (name: unknown): name is CardName => typeof name === "string" && Object.hasOwn(components, name);
const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One card that is complete and says only what the catalog allows. */
export type SafeSpec = { root: string; elements: Record<string, { type: CardName; props: Record<string, unknown>; children: string[] }> };

/**
 * What may be shown of a spec. Only the root is, with props the catalog knows. Everything else json-render can do,
 * such as actions, state, conditions and repeats, is left behind, because a model wrote it.
 */
export function safeSpec(spec: Record<string, unknown>): SafeSpec | undefined {
  const { root, elements } = spec;
  if (typeof root !== "string" || !isFields(elements) || !Object.hasOwn(elements, root)) return undefined;
  const element = elements[root];
  if (!isFields(element) || !isCardName(element.type)) return undefined;
  const props = components[element.type].props.safeParse(element.props);
  return props.success ? { root: "card", elements: { card: { type: element.type, props: props.data, children: [] } } } : undefined;
}

/** `{ shotId: string, takeIds: string[], caption?: string }` */
function shapeOf(name: CardName): string {
  const fields = Object.entries<z.ZodType>(components[name].props.shape).map(([key, type]) => {
    const isMaybe = type instanceof z.ZodOptional;
    return `${key}${isMaybe ? "?" : ""}: ${type instanceof z.ZodArray ? "string[]" : "string"}`;
  });
  return `{ ${fields.join(", ")} }`;
}

/** What Splicey is told about the cards. json-render writes one of its own, which takes ten times the room. */
export function genuiPrompt(): string {
  const cards = Object.entries(components).map(([name, { description }]) => `- ${name} ${shapeOf(name as CardName)}: ${description}`);
  return [
    "You can put a card in your reply where showing is better than telling. Say what matters in plain words first. A card is two lines, each one JSON object on a line of its own, without a code fence:",
    '{"op":"add","path":"/root","value":"a"}',
    '{"op":"add","path":"/elements/a","value":{"type":"CharacterCard","props":{"castId":"<id>"},"children":[]}}',
    "Start each further card with its own /root line.",
    "Cards:",
    ...cards,
    "Use only ids you were given. Never write a price on a card. A card doesn't count as telling the director a price: say it in words too before you press anything that costs.",
  ].join("\n");
}
