import { AgentError } from "../agents/types.ts";
import { meter } from "./meter.ts";
import { NotSent, type Provider } from "./provider.ts";
import { secrets } from "./secrets.ts";
import type { Access, Adapter, MakeAdapter, MediaProvider, ProviderEntry } from "./types.ts";

/**
 * An adapter that asks for its API key right before each call, because the director may have entered another one, or
 * taken it away. Somebody who takes no key is made as usual. Everybody who costs something with every use gets the meter.
 */
export function withKey(entry: ProviderEntry, make: MakeAdapter, access: Omit<Access, "secret" | "meter"> = {}): Adapter {
  const { slot } = entry.auth;
  const shown = make(entry, { ...access, meter });
  if (slot === undefined) return shown;
  /** It is kept while the key is the same, because an adapter remembers some things about its jobs. */
  let known: { secret: string | undefined; adapter: Adapter } | undefined;
  const now = async (signal?: AbortSignal): Promise<Adapter> => {
    const secret = await secrets.get(slot, signal);
    if (!known || known.secret !== secret) known = { secret, adapter: make(entry, { ...access, meter, ...(secret !== undefined && { secret }) }) };
    return known.adapter;
  };

  /** The same `Provider`, with the key of the moment in each of its steps. */
  function sold<P extends Provider>(own: P, pick: (adapter: Adapter) => Provider | undefined): P {
    const its = async (signal?: AbortSignal): Promise<Provider> => {
      const found = pick(await now(signal));
      if (!found) throw new Error(`${entry.label} doesn't do that.`);
      return found;
    };
    return {
      ...own,
      quote: async (order, signal) => (await its(signal)).quote(order, signal),
      ...(own.balance && { balance: async (signal: AbortSignal) => (await its(signal)).balance?.(signal) ?? Promise.reject(new Error(`${entry.label} doesn't say what is left.`)) }),
      ...(own.ready && { ready: async (signal: AbortSignal) => (await its(signal)).ready?.(signal) }),
      submit: async (order) => {
        // Without the key nothing was sent, whatever went wrong with asking for it.
        const provider = await its().catch(() => {
          throw new NotSent(`ALM didn't get the API key for ${entry.label}, so nothing was sent.`);
        });
        return provider.submit(order);
      },
      poll: async (id, signal) => (await its(signal)).poll(id, signal),
      fetch: async (id, folder, signal) => (await its(signal)).fetch(id, folder, signal),
      cancel: async (id) => (await its()).cancel(id),
    };
  }

  const { models, draw, media, voice } = shown;
  return {
    ...shown,
    probe: async (signal, folder) => (await now(signal)).probe(signal, folder),
    ...(models && {
      models: {
        ...models,
        run: async (ask, limits) => {
          const { models: its } = await now(limits.signal).catch((error: unknown) => {
            limits.signal.throwIfAborted();
            throw new AgentError("broken", error instanceof Error ? error.message : `ALM didn't get the API key for ${entry.label}.`, { cause: error });
          });
          if (!its) throw new Error(`${entry.label} can't write.`);
          return its.run(ask, limits);
        },
      },
    }),
    ...(draw && {
      draw: async (order, limits) => {
        const { draw: its } = await now(limits.signal);
        if (!its) throw new Error(`${entry.label} can't draw.`);
        return its(order, limits);
      },
    }),
    ...(media && { media: sold<MediaProvider>(media, (adapter) => adapter.media) }),
    ...(voice?.speech && { voice: { ...voice, speech: sold(voice.speech, (adapter) => adapter.voice?.speech) } }),
  };
}
