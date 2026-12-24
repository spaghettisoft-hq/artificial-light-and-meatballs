import { higgsfieldCli, isSignedOut, refusal } from "../higgsfield/cli.ts";
import { higgsfield } from "../higgsfield/higgsfield.ts";
import type { MakeAdapter, Standing } from "../types.ts";

/** Higgsfield, through its own CLI, for pictures, clips and voices. All of them are the same kind of job there. */
const make: MakeAdapter = ({ id, label, billing }, { command = "higgsfield" }) => {
  const provider = higgsfield({ cli: higgsfieldCli(command) });
  const media = { ...provider, makes: ["draw", "video"] as const };
  return {
    id,
    unit: billing.unit,
    async probe(signal) {
      const standing = (state: Standing["state"], says: string): Standing => ({ state, says, until: null, checkedAt: new Date().toISOString() });
      try {
        await provider.balance?.(signal);
        return standing("ready", `${label} works.`);
      } catch (error) {
        signal.throwIfAborted();
        if (isSignedOut(error)) return standing("signIn", refusal(error)?.message ?? `${label} is signed out.`);
        return standing("broken", `${label} didn't answer.`);
      }
    },
    media,
    voice: { speech: media },
  };
};
export default make;
