import type { Campaign } from "../campaigns/campaigns";
import { type EntityOf, newId, type PatchOf } from "../protocol";
import { pageHref } from "../shell/router";
import type { Store } from "../store";

type Kit = EntityOf<"brand">;
type Project = EntityOf<"project">;

/**
 * Something we make films about, such as Whistle-Stop. It is all the versions of its kit together, and the
 * first one's id is its own. A product with no logo and no colors yet is a kit with nothing in it but a name.
 */
export type Product = {
  id: string;
  name: string;
  /** The newest version, which new work gets. */
  kit: Kit;
  /** Newest first. */
  versions: Kit[];
};

/** A product's id is its first version's too, and its address shows the newest. So the first version has an address that says so. */
const FIRST = "~first";

const known = new WeakMap<readonly Kit[], ReadonlyMap<string, Product>>();

/** Every product, by its id and by the id and the address of each version. The same map comes back until a kit changes. */
function index(store: Store): ReadonlyMap<string, Product> {
  const kits = store.list("brand");
  const before = known.get(kits);
  if (before) return before;
  const families = new Map<string, Kit[]>();
  for (const kit of kits) {
    const id = kit.data.productId ?? kit.id;
    families.set(id, [...(families.get(id) ?? []), kit]);
  }
  const found = new Map<string, Product>();
  for (const [id, family] of families) {
    const versions = family.toSorted((a, b) => b.data.version - a.data.version || (a.id < b.id ? 1 : -1));
    const [kit] = versions;
    if (!kit) continue;
    const product = { id, name: kit.data.name.trim() || "Unnamed", kit, versions };
    for (const each of [id, id + FIRST, ...versions.map((version) => version.id)]) found.set(each, product);
  }
  known.set(kits, found);
  return found;
}

export const productsOf = (store: Store): Product[] => [...new Set(index(store).values())].sort((a, b) => a.name.localeCompare(b.name));

/** `id` is the product's, or that of any version of its kit, as an address has it. */
export const productAt = (store: Store, id: string | null | undefined): Product | undefined => (id ? index(store).get(id) : undefined);

export const productOf = (store: Store, project: Project | undefined): Product | undefined => productAt(store, project?.data.productId ?? project?.data.brandId);

/**
 * A film with a cut he approved is finished work, and the studio keeps it on the kit it was made with. Until
 * its cuts are on this device it may be one, and then it is treated as one.
 */
export const isApproved = (store: Store, projectId: string): boolean => !store.hasProject(projectId) || store.list("cut", projectId).some(({ data }) => data.status === "approved");

/** Finished work can be under another product than its kit's. It can't be under none, because its kit says one. */
export const canLeave = (store: Store, { id, data }: Project): boolean => !data.brandId || !isApproved(store, id);

function placeIn(store: Store, { id, data }: Project, product: Product | null): PatchOf<"project"> {
  // Its campaign is one of the workspace it leaves.
  const left = data.campaignId === undefined ? {} : { campaignId: null };
  if (isApproved(store, id)) return { ...left, productId: product && productAt(store, data.brandId)?.id !== product.id ? product.id : null };
  return { ...left, brandId: product?.kit.id ?? null, productId: null };
}

const PATIENCE_MS = 3000;

/** What is in a film can come a moment after it, on a device that is new or was away. Offline there is nothing to wait for. */
function whenRead(store: Store, projectIds: readonly string[]): Promise<void> {
  const isRead = () => store.status !== "live" || projectIds.every((id) => store.hasProject(id));
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      stop();
      done();
    };
    const timer = setTimeout(finish, PATIENCE_MS);
    const stop = store.subscribe(() => isRead() && finish());
  });
}

/** Puts films under another product, or under none, as one step. `campaign` is one of that product's. */
export async function moveTo(store: Store, projectIds: readonly string[], product: Product | null, campaign?: Campaign): Promise<void> {
  // Whether a film is approved decides how it moves.
  if (!projectIds.every((id) => store.hasProject(id))) await whenRead(store, projectIds);
  const canGo = (project: Project) => product !== null || canLeave(store, project);
  const moving = projectIds.flatMap((id) => store.get("project", id) ?? []).filter((project) => productOf(store, project)?.id !== product?.id && canGo(project));
  const [first] = moving;
  if (!first) return;
  const what = moving.length === 1 ? first.data.title : `${moving.length} projects`;
  store.change(product ? `Move ${what} to ${product.name}` : `Take ${what} out of its workspace`, (tx) => {
    for (const project of moving) tx.patch("project", project.id, { ...placeIn(store, project, product), ...(campaign && { campaignId: campaign.id }) });
  });
  store.say(product ? `${what} ${moving.length === 1 ? "is" : "are"} in ${product.name} now.` : `${what} ${moving.length === 1 ? "has" : "have"} no workspace now.`);
}

/** Where a version is shown. The product's own address is its newest. */
export const hrefOfVersion = (product: Product, { id }: Kit): string => pageHref("products", id === product.kit.id ? product.id : id === product.id ? id + FIRST : id);
export const versionAt = (product: Product, item: string): Kit => {
  const wanted = item === product.id + FIRST ? product.id : item === product.id ? product.kit.id : item;
  return product.versions.find(({ id }) => id === wanted) ?? product.kit;
};

/** Whether a film is in it or was made with its kit. An approved film can be under another product and still have this one's kit. */
export const isNeeded = (store: Store, { id, versions }: Product): boolean =>
  store.list("project").some((project) => productOf(store, project)?.id === id || versions.some((version) => version.id === project.data.brandId));

export function removeProduct(store: Store, { name, versions }: Product): void {
  store.change(`Delete ${name}`, (tx) => {
    for (const { id } of versions) tx.delete(id);
  });
  store.say(`${name} is deleted.`);
}

/** The address of a product that has no name yet. It is made when it gets one, so turning back leaves nothing behind. */
export const NEW = "new";

/** A name is all it takes. Returns its id. */
export function makeProduct(store: Store, name: string, id: string = newId()): string {
  store.change("Start a workspace", (tx) => {
    const data = { name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
    tx.create("brand", { id, projectId: null, data });
  });
  return id;
}
