import { downloadUrl } from "../media";
import { type EntityOf, newId } from "../protocol";
import { settled, type Store } from "../store";

type Asset = EntityOf<"asset">;
type Job = EntityOf<"job">;

const isOver = ({ data }: Job) => !["queued", "running"].includes(data.status);

/** Waits for something to be in the store. */
function wait<T>(store: Store, find: () => T | undefined): Promise<T> {
  const now = find();
  if (now !== undefined) return Promise.resolve(now);
  return new Promise((resolve) => {
    const stop = store.subscribe(() => {
      const found = find();
      if (found === undefined) return;
      stop();
      resolve(found);
    });
  });
}

/** What a job made, once all of it is here and as long as none of it was deleted. */
function filesOf(store: Store, { data }: Job): Asset[] | undefined {
  const ids = Array.isArray(data.result?.assetIds) ? data.result.assetIds.map(String) : [];
  const files = ids.flatMap((id) => store.get("asset", id) ?? []);
  return files.length === ids.length ? files : undefined;
}

export type Audience = "private" | "public";
type Wanted = { cutId: string; rev: number; presets: readonly string[]; audience: Audience };

const madeFrom = ({ data: { type, input } }: Job, { cutId, rev, presets, audience }: Wanted): boolean =>
  type === "export" && input.cutId === cutId && input.rev === rev && input.audience === audience && presets.join() === String(input.presets);

/**
 * Resolves when the studio has a cut as he sees it, with the picture he just put on it. Throws a sentence
 * that he can read when it doesn't get there, because the work would be about an older one.
 */
export async function whenSent(store: Store, cutId: string): Promise<void> {
  const projectId = store.get("cut", cutId)?.projectId;
  if (!projectId) return;
  store.endBurst();
  // A picture for one size is for all of them.
  const familyOf = (id: string) => store.get("cut", id)?.data.versionOf ?? id;
  const isComing = () => store.uploads.waitingFor(projectId).some(({ goal }) => goal?.to === "picture" && familyOf(goal.cutId) === familyOf(cutId));
  const isSending = () => store.isSending(projectId) || isComing();
  await settled(store, () => !isSending());
  if (store.lostEdits().some(({ entity }) => entity.id === cutId)) throw new Error("Something you changed here is waiting for your answer. Settle that first.");
  if (isSending()) throw new Error("Your last change isn’t in the studio yet, so the file would be an old one. Try again in a moment.");
}

/** Somebody may go on editing while a file is made. More often than this, and he hears about it. */
const TRIES = 3;

/**
 * The finished files of a cut as it is now. If they were made already, by this page or by the crew,
 * those come back. Throws a sentence that he can read.
 */
export async function makeFiles(store: Store, cutId: string, presets: readonly string[], audience: Audience = "private"): Promise<Asset[]> {
  for (let left = TRIES; ; left--) {
    await whenSent(store, cutId);
    const cut = store.get("cut", cutId);
    if (!cut?.projectId) throw new Error("That one isn’t here any more.");
    const job = await finished(store, cut.projectId, { cutId, rev: cut.rev, presets, audience });
    if (job.data.status === "succeeded") return wait(store, () => filesOf(store, job));
    // The worker makes nothing from a version that is no longer the one asked for.
    const hasMoved = store.get("cut", cutId)?.rev !== cut.rev;
    if (!hasMoved || left <= 1) throw new Error(job.data.error ?? "That file didn’t come out. Try again.");
  }
}

/** The job that makes these files, once it is over. */
async function finished(store: Store, projectId: string, wanted: Wanted): Promise<Job> {
  // A file he deleted from the library is made again.
  const known = store.list("job", projectId).find((job) => madeFrom(job, wanted) && (!isOver(job) || (job.data.status === "succeeded" && filesOf(store, job))));
  const id = known?.id ?? newId();
  if (!known) await store.startJob({ id, type: "export", projectId, input: { ...wanted, presets: [...wanted.presets] } });
  return wait(store, () => {
    const found = store.get("job", id);
    return found && isOver(found) ? found : undefined;
  });
}

export function download({ data }: Asset): void {
  const link = document.createElement("a");
  link.href = downloadUrl(data) ?? "";
  link.download = data.name;
  link.click();
}

const bytesOf = async ({ data }: Asset): Promise<Blob> => {
  const response = await fetch(`/media/${data.sha256}`);
  if (!response.ok) throw new Error("The file didn’t arrive. Try again.");
  return new Blob([await response.arrayBuffer()], { type: data.mime });
};

/** Whether this browser can put such a file on the clipboard. None takes a video yet, except inside some apps. */
export const canCopy = (mime: string): boolean =>
  typeof ClipboardItem !== "undefined" && (ClipboardItem.supports ? ClipboardItem.supports(mime) : mime === "image/png");

/** Call this straight from the click. The browser lets the file come later, and Safari only then. */
export function copyFile(mime: string, file: Promise<Asset>): Promise<void> {
  return navigator.clipboard.write([new ClipboardItem({ [mime]: file.then(bytesOf) })]);
}

/** The share sheet of a phone or a Mac, which goes straight to a chat. */
export const canShare = (mime: string): boolean =>
  typeof navigator.canShare === "function" && matchMedia("(pointer: coarse)").matches && navigator.canShare({ files: [new File([], "file", { type: mime })] });

export const asFile = async (asset: Asset): Promise<File> => new File([await bytesOf(asset)], asset.data.name, { type: asset.data.mime });
