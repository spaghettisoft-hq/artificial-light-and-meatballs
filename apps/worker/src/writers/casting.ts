import type { DataOf } from "../../../web/src/protocol/index.ts";
import type { JobContext } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { WRITERS } from "./cast.ts";

export type Casting = NonNullable<DataOf<"project">["casting"]>;

/** Two casts of one film. Whoever has a role keeps it until somebody else gets it: the brief names them already, so the editor doesn't say it again. */
const joined = (now: Snapshot, casting: Casting, old: Casting): Casting =>
  [...casting, ...old.filter(({ role, characterId }) => !casting.some((one) => one.role === role || one.characterId === characterId) && now.has(characterId))];

/** Says in the film who plays what, so that the director sees whom ALM took, and one press changes it. */
export async function castFilm({ writes }: JobContext, now: Snapshot, step: string, casting: Casting): Promise<void> {
  await writes.signedBy(WRITERS).edit(step, now.project, "Cast the film", ({ casting: old = [] }) => {
    const next = joined(now, casting, old);
    return JSON.stringify(next) === JSON.stringify(old) ? undefined : { casting: next };
  });
}

/** The same with more people in it. */
export async function joinCast({ writes }: JobContext, now: Snapshot, step: string, more: Casting): Promise<void> {
  await writes.signedBy(WRITERS).edit(step, now.project, "Cast the film", ({ casting = [] }) => ({ casting: [...casting.filter(({ role }) => !more.some((one) => one.role === role)), ...more] }));
}
