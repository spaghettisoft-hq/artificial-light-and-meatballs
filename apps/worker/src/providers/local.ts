import { AsyncLocalStorage } from "node:async_hooks";

/**
 * What ALM says in a claim when nothing in the job may leave this machine, as in a film of the `private` workspace.
 * `provider` does everything that a model is needed for. Without one, nobody may be asked.
 */
export type Local = { provider?: string | undefined };

const holding = new AsyncLocalStorage<Local>();

/** Runs a job so that nothing in it reaches anybody outside, whoever it wants to ask. */
export const stayingHere = <T>(local: Local | undefined, work: () => Promise<T>): Promise<T> => (local ? holding.run(local, work) : work());

/** What the job that is running here is held to, if it is. */
export const heldTo = (): Local | undefined => holding.getStore();
