import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import { canonicalId, isFreeDrawer, PROVIDERS, type ProviderInfo, writtenName } from "../protocol/providers";
import type { ModelStanding, Vendor } from "../protocol/settings";
import { idFrom } from "../protocol/uuid";
import { isSignedIn } from "../settings/connect";
import { DRAWERS, MOST_WRITERS, WRITERS } from "../settings/connections";
import { settled, type Store } from "../store";

/** How many scenes the writers add. ALM takes no other number. */
const ADDED = 2;

/** Every time the writers were asked to go on with this film, oldest first. */
const allOf = (store: Store, projectId: string): Work[] => workOf(store, "write", projectId).filter(({ input }) => input.from === "film");

/** The one that is going, whoever asked for it and wherever, or else the last one. */
export function writingOf(store: Store, projectId: string): Work | undefined {
  const all = allOf(store, projectId);
  return all.find(isGoing) ?? all.at(-1);
}

/**
 * The same id for the same try, in every window and after a crash. So two presses at once ask for one job, and the
 * studio makes one of it. It says when the film was made, and later tries come after earlier ones.
 */
function idOf(projectId: string, what: string, nth: number): string {
  const time = ((Number.parseInt(projectId.replace("-", "").slice(0, 12), 16) || 0) + nth).toString(16).padStart(12, "0").slice(-12);
  return `${time.slice(0, 8)}-${time.slice(8)}${idFrom(`${projectId} ${what} ${nth}`).slice(13)}`;
}

/**
 * Asks somebody for two more scenes. From here on the words of the film go to them, so only a press of the director's
 * calls this. The job names who they chose, so a change of Settings on its way there sends the film to nobody else.
 * Nothing is asked twice while one is going. It says whether it was asked for.
 */
export async function startWriting(store: Store, projectId: string, vendor: Vendor): Promise<boolean> {
  if (isGoing(writingOf(store, projectId))) return true;
  if (!(await choose(store, vendor))) return false;
  const all = allOf(store, projectId);
  if (all.some(isGoing)) return true;
  startWork(store, "write", projectId, { from: "film", add: ADDED, writer: vendor, run: idOf(projectId, "run", all.length) }, idOf(projectId, "write", all.length));
  return true;
}

/**
 * ALM takes the job only for whoever Settings says, so the choice has to be there first. Writers who can't write yet
 * make room. Whoever can draw draws the new scenes too, as the page has said, so they are chosen for that as well.
 */
async function choose(store: Store, vendor: Vendor): Promise<boolean> {
  const id = canonicalId(vendor);
  const draws = isFreeDrawer(id);
  const isThere = () => store.settings.told?.editor === vendor && (!draws || store.settings.told.imagesBy === id);
  if (isThere()) return true;
  const { writers } = store.settings.now;
  const able = writers.filter((one) => one !== vendor && isSignedIn(standing(store, one)));
  store.settings.change({ editor: vendor, writers: [vendor, ...able].slice(0, MOST_WRITERS), ...(draws && { imagesBy: id }) });
  // One that the studio refuses goes back to what it was, and it says why.
  await settled(store, () => isThere() || store.settings.now.editor !== vendor);
  return isThere();
}

export const standing = (store: Store, vendor: Vendor): ModelStanding | undefined => store.settings.models.find((one) => one.vendor === vendor);

export type Group = { title: string; /** Somebody is signed in already. */ isReady?: boolean; writers: readonly { vendor: Vendor; info: ProviderInfo }[] };

/** Everybody who can write: first who is ready on this computer, then the other sign-ins, the keys, and the models here. */
export function groupsOf(store: Store): Group[] {
  const isSignIn = ({ auth }: ProviderInfo) => auth.kind === "cli" || auth.kind === "inAppLogin";
  const isReady = (vendor: Vendor) => isSignedIn(standing(store, vendor));
  const having = (title: string, isIn: (one: Group["writers"][number]) => boolean): Group => ({ title, writers: WRITERS.filter(isIn) });
  return [
    { ...having("Ready on this computer", ({ vendor, info }) => isSignIn(info) && isReady(vendor)), isReady: true },
    having("With a sign-in", ({ vendor, info }) => isSignIn(info) && !isReady(vendor)),
    having("With an API key", ({ info }) => info.auth.kind === "apiKey"),
    having("A model on this computer", ({ info }) => info.isLocal),
  ].filter(({ writers }) => writers.length > 0);
}

export const infoOf = (vendor: Vendor | undefined): ProviderInfo | undefined => (vendor === undefined ? undefined : PROVIDERS.get(canonicalId(vendor)));

/** Whoever would draw, by the name the settings have for them: the one the director chose, or else another one who is connected. */
export const drawerIn = (store: Store): Vendor | undefined =>
  [store.settings.now.imagesBy, ...DRAWERS.map(({ id }) => id)].map(writtenName).find((vendor) => isSignedIn(standing(store, vendor)));

/** Chooses who draws from now on, unless they do already. It says whether the studio has it. */
export async function chooseDrawer(store: Store, vendor: Vendor): Promise<boolean> {
  const id = canonicalId(vendor);
  const isThere = () => store.settings.told?.imagesBy === id;
  if (isThere()) return true;
  store.settings.change({ imagesBy: id });
  await settled(store, () => isThere() || store.settings.now.imagesBy !== id);
  return isThere();
}
