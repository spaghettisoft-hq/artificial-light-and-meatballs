import * as z from "zod/mini";
import type { Wish } from "../cards/note";
import type { AudioResult, Provenance, VoiceDirection } from "./audio";
import type { EngineInputs, InspectResult, PostFxResult, PrevisDiagnostic } from "./engine";
import type { DataOf, Kind } from "./entity";
import { author, type Moderation, recipe } from "./kinds";
import type { Settings, Vendor } from "./settings";

const text = z.string();
const entities = z.array(z.unknown());

export const op = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("create"),
    kind: text,
    id: text,
    projectId: z.nullable(text),
    data: z.record(text, z.unknown()),
  }),
  z.object({
    op: z.literal("patch"),
    id: text,
    baseRev: z.number(),
    patch: z.record(text, z.unknown()),
  }),
  z.object({ op: z.literal("delete"), id: text, baseRev: z.number() }),
]);

export type Op = z.infer<typeof op>;

/** `POST /api/changes` */
export const changeRequest = z.object({ id: text, label: text, ops: z.array(op) });
export type ChangeRequest = z.infer<typeof changeRequest>;

export const changeResponse = z.object({ seq: z.number(), entities });

export const conflict = z.object({
  id: text,
  field: text,
  base: z.optional(z.unknown()),
  theirs: z.optional(z.unknown()),
  yours: z.optional(z.unknown()),
});
export type FieldConflict = z.infer<typeof conflict>;

/** 409 */
export const conflictResponse = z.object({
  conflicts: z._default(z.array(conflict), []),
  entities: z._default(entities, []),
});

/** 422 and other refusals. `message` is a plain sentence that can be shown as is. */
export const errorResponse = z.object({ error: z.object({ code: text, message: text }) });

/** The studio came back from a backup, and nobody can approve spending until the director says he has seen it. */
export const recovery = z.object({
  epoch: z.number(),
  at: text,
  /** The file it came back from, and when that was made. */
  backup: text,
  backupAt: text,
  /** Later changes that could still be read in the damaged file. */
  salvaged: z.number(),
  /** The folder with the damaged file. */
  quarantine: text,
});
export type Recovery = z.infer<typeof recovery>;

/** `GET /api/recovery` and `POST /api/recovery/acknowledge` */
export const recovered = z.object({ epoch: z.number(), recovery: z.nullable(recovery) });

/** `GET /api/sync`. With another `epoch` than its copies are from, a client may know more than the studio. */
export const syncResponse = z.object({ seq: z.number(), epoch: z._default(z.number(), 0), recovery: z.optional(recovery), entities });

/** A `change` event from `GET /api/events` */
export const changeEvent = z.object({
  seq: z.number(),
  changeId: text,
  label: text,
  author,
  entities,
});
export type ChangeEvent = z.infer<typeof changeEvent>;

/** `GET /api/entities/{id}/history` */
export const history = z.array(
  z.object({
    seq: z.number(),
    changeId: text,
    label: text,
    author,
    at: text,
    before: z.nullable(z.record(text, z.unknown())),
    after: z.nullable(z.record(text, z.unknown())),
  }),
);
export type HistoryEntry = z.infer<typeof history>[number];

export const health = z.object({ ok: z.boolean(), revision: text });

/** `POST /api/uploads` answers with a place to resume, or the asset if the bytes are stored. */
export const uploadStart = z.union([
  z.object({ assetId: text }),
  z.object({ uploadId: text, offset: z.number() }),
]);
/** How much of a memo has arrived, which is also what a part in the wrong place is answered with. */
export const memoOffset = z.object({ offset: z.number() });

export const uploadPart = z.object({ offset: z.optional(z.number()), assetId: z.optional(text) });

export type UploadRequest = {
  sha256: string;
  bytes: number;
  name: string;
  mime: string;
  projectId?: string;
  /** Strips the sound for good. For personal clips. */
  silentOnly?: boolean;
  rights?: DataOf<"asset">["rights"];
  origin?: DataOf<"asset">["origin"];
  workspace: DataOf<"asset">["workspace"];
  /**
   * Stores a poster, proxy or other copy of this asset. The answer is its `sha256`. A copy of a
   * silent-only clip needs `silentOnly: true`, which says it was made without the sound.
   */
  derivedFrom?: string;
  /** What is in it, by id. Every rights check follows these too. */
  madeFrom?: string[];
};

/** The settings a job started with. ALM fills them in, and a step of a run hands them on. */
export type JobSettings = Omit<Settings, "talkKey" | "onboarding" | "updateChannel">;

/**
 * What each job type takes. `POST /api/jobs` sends `{ id, type, projectId, input }`. Those of the ALM Engine are free and
 * stay on this machine, and the server refuses one that names somebody outside or a price.
 */
export type JobInputs = EngineInputs & {
  derive: { assetId: string };
  /** Without a beat it says up to 2,000 characters in a project, or 300 with a null `projectId`. A `referenceAudio` takes `consentVerified: true`. */
  voice: { beatId?: string; text: string; voice: NonNullable<DataOf<"character">["voice"]> } & VoiceDirection;
  /** `ideaMark` says which idea the round is written from. See `writers/idea-mark.ts`. */
  pitch: { round: number; writers: DataOf<"pitch">["writer"][]; run?: string; ideaMark?: string };
  /**
   * A pitch, or all the drafts of a round, becomes a script. The director's own script, in the idea or on the page,
   * becomes scenes. `film` adds two scenes after the ones that are there and changes none of those. Its `writer`
   * is who the director chose, by the name in the settings, and nobody else hears of the film. `run` marks the jobs of
   * one run from an idea to its drawings.
   */
  write: ({ pitchId: string; keptLineIds: string[] } | { from: "drafts"; round: number } | { from: "idea" | "script" } | { from: "film"; add: 2; writer: Vendor }) & { run?: string };
  crew: { prompt: string; context: Record<string, unknown> };
  notes: { noteIds: string[] };
  panel: { cutId: string; seats: string[] };
  quote: { items: QuoteRequest["items"] };
  /** Draws a place of a film with nobody in it. `over` is the picture he wants another one for. */
  place: { setId: string; over?: string; run?: string };
  /**
   * Free. `plan` says how many takes each shot of a film wants. With an approval it waits for its takes, tries a
   * plain failure once more, has every take looked at, and puts the first cut together.
   */
  produce: { ask: "plan"; /** Which script it is for. */ mark: string } | { approvalId: string; quoteId: string };
  /**
   * Draws somebody from the front, 1 to 3 times, and three without a `count`. Each joins `mockups` on the character
   * as it is drawn. The job's `projectId` is the film it is for, also for somebody of the studio. Without one,
   * `productId` says whose look they get. `over` is the picture he wants another version of, `note` what he said
   * and drew about it, and `change` the same in a sentence.
   */
  mockup: { characterId: string; count?: number; versions?: { description: string; wardrobe: string }[]; over?: string; note?: Wish; change?: string; productId?: string; run?: string; settings?: JobSettings };
  /**
   * Makes the whole sheet of somebody whose front he approved, or of another of their looks. It leaves alone every
   * place that has a picture. `only` is one place, and that again.
   */
  develop: {
    characterId: string;
    lookId?: string;
    only?: Pick<NonNullable<DataOf<"character">["sheet"]>[number], "place" | "feeling" | "outfitId"> & { over?: string; note?: Wish; /** 1 to 3 to choose from. */ count?: number; /** What should be different, in a sentence. */ change?: string };
    run?: string;
    settings?: JobSettings;
  };
  /**
   * Drafts what a workspace or a campaign doesn't say yet. `projectId` is null, and only one runs at a time for each.
   * `brief` is what the director wrote about the brand elsewhere, at most `LONGEST_BRIEF` letters of it.
   */
  kit: { productId: string; campaignId?: string; brief?: string };
  /** Draws a person, a place and a card in the look of a workspace or a campaign, for him to judge it by. */
  proof: { productId: string; campaignId?: string };
  /**
   * Free, on a subscription. The server makes the waiting take, and refuses a provider that charges. `sceneIds` are the
   * only scenes that its run goes on to.
   */
  draw: { shotId: string; takeId: string; recipe: DataOf<"take">["recipe"]; run?: string; sceneIds?: string[] };
  /** Made by the server from a quote. `POST /api/jobs` refuses it. */
  generate: { quoteId: string; recipe: DataOf<"take">["recipe"] } & (
    | { shotId: string; takeId: string }
    /** What the line said, and who said it, when it was priced. */
    | { beatId: string; line: string; speaker?: string }
  );
  /** Without a `cutId` it renders the project's live film. */
  render: { cutId?: string; preset: string };
  /** `rev` says which version of the cut was asked for, so the file can be found again while nothing changed. */
  export: { cutId: string; rev?: number; presets: string[]; audience: "private" | "public" };
  /** Looks for a kit's icon at a web address. Only the director starts it, and `projectId` is the kit's own, so null in the studio. */
  icon: { brandId: string; url: string };
  /** Writes down one phrase of a memo, in samples. Only the director starts it, with a null `projectId`. */
  transcribe: { memoId: string; from: number; to: number };
};
export type JobType = keyof JobInputs;
/** A longer one is refused. */
export const LONGEST_BRIEF = 24_000;

/** What `job.result` holds once these jobs succeed. */
export type JobResults = {
  /** `skipped` says why a line has no new voice. A sample always has an `assetId`. */
  voice: { assetId?: string; skipped?: string; /** Which model said it. */ provenance?: Provenance };
  /** In the order of the scenes. A scene that is only words on screen has no shot. `pitchId` is the script the scenes were made from, and `wroteBy` the vendor of its editor. */
  write: { sceneIds: string[]; shotIds: string[]; replaced: number; pitchId?: string; wroteBy?: string };
  /** In the order they were drawn. */
  mockup: { assetIds: string[] };
  develop: { assetIds: string[] };
  /** With the kit's own field names. */
  kit: { draft: Partial<DataOf<"brand">> };
  proof: { assetIds: string[] };
  /** One price for each item, in the same order. */
  quote: { centicredits: number[]; balanceCenticredits?: number; referenceHashes?: Record<string, string>[] };
  produce: { takes: { shotId: string; takes: number; why: string }[] } | { cutId?: string };
  /** `skipped` says why a paid voice isn't on its line. Its sound is stored all the same. */
  generate: { assetId: string; skipped?: string };
  icon: { assetId: string };
  /** Empty when nobody spoke. */
  transcribe: { text: string };
  /** The clip, its other passes as they were asked for, and a picture for each of `keyframeFrames`. `usedSoftwareGl` says that this machine drew it without its graphics card. */
  previs: { assetId: string; clayAssetId?: string; depthAssetId?: string; keyframeAssetIds?: string[]; diagnostics: PrevisDiagnostic[]; usedSoftwareGl?: boolean };
  /** The picture or clip with its effects, or the frames in which it lost the logo. */
  postfx: PostFxResult;
  /** What to see to before the shoot, and a fix for the page to do when the director presses it. */
  inspect: InspectResult;
  /** The file that a model or a change of tempo made, or the beats of some music. */
  audio: AudioResult;
};

/** `POST /api/quotes` */
export const quoteRequest = z.object({
  id: text,
  projectId: text,
  /** A take of a shot, or a voice for a line. */
  items: z.array(z.union([z.object({ shotId: text, recipe }), z.object({ beatId: text, recipe })])),
});
export type QuoteRequest = z.infer<typeof quoteRequest>;

/** The result of a `quote` job: one price for each item, in the same order, and the SHA-256 of what goes out for each of its files. */
export const quoteResult = z.object({ centicredits: z.array(z.number()), balanceCenticredits: z.optional(z.number()), referenceHashes: z.optional(z.array(z.record(z.string(), z.string()))) });

/** `POST /api/approvals` */
export type ApprovalRequest = {
  id: string;
  quoteId: string;
  capCenticredits: number;
  reason: string;
  basis?: string;
  expiresAt?: string;
};

/** `POST /api/approvals/{id}/jobs` */
export type MoreJobs = { quoteId: string };

/** `POST /api/approvals/{id}/decide` */
export type ApprovalDecision = { decision: "approved" | "declined"; capCenticredits?: number; /** What the director said, when he decided it by voice. */ words?: string };

/** `POST /api/jobs/{id}/settle` */
export type SettleRequest = { chargedCenticredits: number };

/** `POST /api/worker/jobs/{id}/paid` sends `{ lease, step }`. */
export type PaidStep =
  | { type: "submitting" }
  | { type: "accepted"; providerJobId: string }
  /** `referenceChanged` when a file isn't the one it was priced with any more, and `moderation` when the provider's filter said no. Nobody tries either again without a new yes. */
  | { type: "unsent"; error: string; referenceChanged?: boolean; moderation?: Moderation }
  | {
      type: "settled";
      outcome: "succeeded" | "failed" | "refunded";
      chargedCenticredits: number;
      result?: { assetId: string };
      error?: string;
      /** Its filter said no. Not with `succeeded`. */
      moderation?: Moderation;
    }
  /** With a `result`, the file is kept and counts once the director settles the cost. */
  | { type: "unclear"; error: string; result?: { assetId: string }; moderation?: Moderation };

/** `POST /api/exports/check` */
export type ExportCheck = { cutId: string; audience: "private" | "public" };
export const exportProblems = z.object({
  problems: z.array(z.object({ code: text, message: text, kind: text, id: z.nullable(text) })),
});
export type ExportProblem = z.infer<typeof exportProblems>["problems"][number];

/** `GET /api/search?q=&project=&workspace=` */
export const searchResults = z.object({
  results: z.array(z.object({ id: text, kind: text, projectId: z.nullable(text), title: text, text })),
});

export type NewEntity<K extends Kind> = { id?: string; projectId: string | null; data: DataOf<K> };
