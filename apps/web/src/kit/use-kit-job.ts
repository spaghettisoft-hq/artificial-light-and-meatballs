import { useCallback, useState } from "react";
import { newId } from "../protocol";
import { RequestError, settled, type Store, useSelect, useStore } from "../store";

type KitJob = "kit" | "proof";

const jobsOf = (store: Store, type: KitJob, productId: string, campaignId: string | undefined) =>
  store
    .list("job", null)
    .filter(({ data }) => data.type === type && data.input.productId === productId && data.input.campaignId === campaignId)
    .toSorted((a, b) => (a.id < b.id ? 1 : -1));

/**
 * Asks ALM for something about a workspace or a campaign. Both kinds are free. Nobody has to wait on the page. `brief`
 * is for a `kit`: words from elsewhere to draft from. Says whether it started, and tells the director why when it didn't.
 */
export async function startKitJob(store: Store, type: KitJob, productId: string, campaignId?: string, brief?: string): Promise<boolean> {
  try {
    // It reads what he just said, so the studio has to have it.
    await settled(store, () => store.waitingCount === 0);
    await store.startJob({ id: newId(), type, projectId: null, input: { productId, ...(campaignId && { campaignId }), ...(brief && { brief }) } });
    return true;
  } catch (error) {
    const why = error instanceof RequestError && error.status < 500 ? error.message : "The studio is out of reach, so ALM didn’t start. Try again when it is back.";
    // Nobody keeps the brief, so it has to come again.
    store.say(brief ? `${why} Your brief wasn’t read, so bring it again later.` : why);
    return false;
  }
}

/** What became of the last one. */
export function useKitJob(type: KitJob, productId: string, campaignId?: string) {
  const store = useStore();
  const [isAsking, setAsking] = useState(false);
  const job = useSelect((each) => jobsOf(each, type, productId, campaignId)[0]);
  const start = useCallback(async () => {
    setAsking(true);
    await startKitJob(store, type, productId, campaignId);
    setAsking(false);
  }, [store, type, productId, campaignId]);
  const status = job?.data.status;
  return {
    job,
    start,
    isGoing: isAsking || status === "queued" || status === "running",
    /** What it says while it works, such as that drawing waits. */
    message: job?.data.progress?.message,
    problem: status === "failed" ? (job?.data.error ?? "That didn’t work. Try again.") : undefined,
  };
}
