import { createHash } from "node:crypto";
import type { DataOf, EntityOf, Kind, Op, PatchOf } from "../../web/src/protocol/index.ts";
import { type Hold, Refused } from "./http.ts";
import { type Library, patchOf } from "./library.ts";

/** An id made from another one and a name, always the same. It keeps the first one's time. */
export function idFrom(id: string, name: string): string {
  const hash = createHash("sha256").update(`${id}/${name}`).digest("hex");
  return `${id.slice(0, 13)}-7${hash.slice(0, 3)}-8${hash.slice(3, 6)}-${hash.slice(6, 18)}`;
}

/** Which entity to change. An `EntityOf<K>` fits. */
export type Target<K extends Kind> = { kind: K; id: string; projectId: string | null };

const ATTEMPTS = 5;

/**
 * Everything one job writes. Each write has a name, and its id is made from that and the job's own
 * id. So a job that runs again after a crash repeats itself instead of doing things twice.
 */
export class Writes {
  private readonly library: Library;
  private readonly jobId: string;
  private readonly hold: Hold;

  constructor(library: Library, jobId: string, hold: Hold) {
    this.library = library;
    this.jobId = jobId;
    this.hold = hold;
  }

  /** The same job's writes, signed by somebody else, such as the crew. With its lease, a job may do what only it may. */
  signedBy(name: string, lease?: string): Writes {
    return new Writes(this.library.signedBy(name, lease), this.jobId, this.hold);
  }

  /** The same id every time for one name in one job. It sorts by when the job was made. */
  idFor(step: string): string {
    return idFrom(this.jobId, step);
  }

  /** Sends one change, unless an earlier run of this job already did. */
  async change(step: string, label: string, ops: Op[]): Promise<void> {
    try {
      await this.library.change(this.idFor(step), label, ops, this.hold);
    } catch (error) {
      if (!(error instanceof Refused) || error.code !== "id_reused") throw error;
    }
  }

  /**
   * Reads, decides and writes, and starts over when somebody wrote in between. `decide` returns
   * nothing when there is nothing left to do, and then this returns false.
   */
  async edit<K extends Kind>(
    step: string,
    { kind, id, projectId }: Target<K>,
    label: string,
    decide: (data: DataOf<K>) => PatchOf<K> | undefined | Promise<PatchOf<K> | undefined>,
  ): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      const entity: EntityOf<K> | undefined = await this.library.find(kind, id, projectId, this.hold.signal);
      const patch = entity && (await decide(entity.data));
      if (!entity || !patch) return false;
      try {
        await this.change(step, label, [patchOf(entity, patch)]);
        return true;
      } catch (error) {
        if (!(error instanceof Refused) || error.status !== 409 || attempt === ATTEMPTS) throw error;
      }
    }
  }
}
