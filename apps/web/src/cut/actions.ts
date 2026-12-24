import type { ProjectFilm } from "../player";
import { type FilmLook, lookOf } from "../film";
import { kitOf } from "../kit/kit-of";
import { type DataOf, newId } from "../protocol";
import type { Store } from "../store";
import type { Cut, Edit } from "./edit/shots";
import { frozen } from "./first-cut";
import { lastEdited } from "./last-edited";
import { startNext } from "./next-version";

/** Cuts, newest first. One with nothing in it is left out, such as the shell of an imported film. */
export const cutsOf = (store: Store, projectId: string): Cut[] =>
  store
    .list("cut", projectId)
    .filter(({ data }) => data.sections.length > 0)
    .sort((a, b) => b.data.number - a.data.number);

/**
 * The cut to open when nobody said which: the main one, or else the one he edited last, here or on another
 * device. Without either it is the newest that isn't made of temporary files, because that is only a try-out.
 */
export function cutToOpen(store: Store, projectId: string, cuts: readonly Cut[]): Cut | undefined {
  const mainId = store.get("project", projectId)?.data.mainCutId;
  const his = cuts.filter(({ updatedBy }) => updatedBy.type === "owner").toSorted((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const isTemp = ({ data }: Cut) => data.sections.some((section) => section.type !== "card" && store.get("asset", section.assetId)?.data.rights === "temp");
  const lastId = lastEdited(projectId);
  return cuts.find(({ id }) => id === mainId) ?? cuts.find(({ id }) => id === lastId) ?? his[0] ?? cuts.find((cut) => !isTemp(cut)) ?? cuts[0];
}

/** Freezes the live film into the next cut. Returns its id, or null when there is nothing to freeze. */
export function makeCut(store: Store, projectFilm: ProjectFilm): string | null {
  const { projectId } = projectFilm;
  const film = projectFilm.filmFor(undefined);
  const id = newId();
  const made = film && frozen(store, projectId, film, id);
  if (!made) return null;
  store.change(`Make ${made.cut.name}`, (tx) => {
    tx.create("cut", { id, projectId, data: made.cut });
    tx.patch("project", projectId, made.project);
  });
  return id;
}

/**
 * Saves an edit. An approved cut is fixed, so its first edit starts the next one instead. Returns the
 * cut that has the edit, and the change that made it. `also` goes with it in the same step.
 */
export function saveEdit(store: Store, cut: Cut, label: string, { sections, mix, signs, captions }: Edit, also: Pick<Partial<DataOf<"cut">>, "basis"> & { look?: FilmLook } = {}): { cutId: string; changeId: string | null } {
  const edit = { sections: [...sections], mix, ...(signs && { signs }), ...(captions && { captions }), ...also };
  if (cut.data.status !== "approved" || !cut.projectId) {
    return { cutId: cut.id, changeId: store.change(label, (tx) => tx.patch("cut", cut.id, { ...edit, status: "draft" })) };
  }
  return startNext(store, { ...cut, projectId: cut.projectId }, label, edit);
}

/** How the brand sets words by now, when this cut was made before it had a say. Once it has a look, it keeps it. */
export function lookFor(store: Store, cut: Cut | undefined): FilmLook | undefined {
  if (!cut || cut.data.look) return undefined;
  const project = store.get("project", cut.projectId);
  return project && lookOf(kitOf(store, project.data), store.list("asset"), project);
}

/** Only when he asks. An approved cut stays as it is, and the next one has the type. */
export const setInBrandType = (store: Store, cut: Cut, look: FilmLook): string => saveEdit(store, cut, "Use the brand’s type", cut.data, { look }).cutId;

const PATIENCE_MS = 8000;

/** Resolves when the studio has every edit. It works from what it has, so his last one has to be there first. */
export function allSent(store: Store): Promise<void> {
  if (store.waitingCount === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const stop = store.subscribe(() => {
      if (store.waitingCount > 0) return;
      clearTimeout(timer);
      stop();
      resolve();
    });
    const timer = setTimeout(() => {
      stop();
      reject(new Error("Nobody answered."));
    }, PATIENCE_MS);
  });
}

/** Asks for the cut's own film, which Review needs before it can be approved. An edit on its way takes the old one off. */
export async function renderForReview(store: Store, cutId: string): Promise<void> {
  await allSent(store);
  const cut = store.get("cut", cutId);
  if (!cut || cut.data.renderAssetId || cut.data.status === "approved" || !cut.projectId) return;
  const isComing = store
    .list("job", cut.projectId)
    .some(({ data }) => data.type === "render" && data.input.cutId === cut.id && (data.status === "queued" || data.status === "running"));
  // A render that is under way notices that the cut changed and goes again by itself.
  if (isComing) return;
  await store.api.createJob({ id: newId(), type: "render", projectId: cut.projectId, input: { cutId: cut.id, preset: "review" } });
}
