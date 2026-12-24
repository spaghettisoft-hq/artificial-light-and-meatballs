import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import * as z from "zod/mini";
import curated from "./catalog.json" with { type: "json" };
import { type Platform, PLATFORMS, thisPlatform, toolsFolder } from "./folder.ts";

/** Models a person added themselves. It sits in the tools folder, and ALM only reads it. */
export const CUSTOM_MODELS = "custom-models.json";

const TTS_ADAPTERS = ["kokoro", "piper-onnx", "os-voice"] as const;
const STT_ADAPTERS = ["parakeet", "whisper"] as const;
export type TtsAdapterName = (typeof TTS_ADAPTERS)[number];
export type SttAdapterName = (typeof STT_ADAPTERS)[number];

/** What a model's files are called here, so that its adapter finds them. */
const NEEDED_FILES: Readonly<Record<TtsAdapterName | SttAdapterName, readonly string[]>> = {
  kokoro: ["tokenizer.json", "onnx/model.onnx"],
  "piper-onnx": ["model.onnx", "model.onnx.json"],
  "os-voice": [],
  parakeet: ["model.bin"],
  whisper: ["model.bin"],
};

/** What every model needs that is told how words sound. */
const PHONEMIZER = "espeak-phonemizer";

// ---------------------------------------------------------------------------------------------
// The parts of an entry
// ---------------------------------------------------------------------------------------------

const words = z.string().check(z.trim(), z.minLength(1));
/** What an id can't be: two words that mean something else in a selection, and the files next to the models' folders. */
const RESERVED_IDS = ["recommended", "none", "selection.json", CUSTOM_MODELS];
/** It also names a folder. */
const id = z.string().check(
  z.regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, "An id has small letters, digits, dots and dashes."),
  z.maxLength(80),
  z.refine((one) => !RESERVED_IDS.includes(one), "ALM uses that word itself."),
);
const version = z.string().check(z.regex(/^[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*$/, "A version has letters, digits, dots and dashes."), z.maxLength(80));
/** A place inside the entry's own folder, on every system. */
const path = z.string().check(
  z.regex(/^\w[\w.+-]*(?:\/\w[\w.+-]*)*$/, "This has to be a path inside the model's own folder, such as onnx/model.onnx."),
  z.refine((one) => one.toLowerCase() !== "receipt.json", "ALM writes that file itself."),
);
const url = z.string().check(z.refine(isSafeAddress, "This has to be an https address."));
const sha256 = z.string().check(z.regex(/^[0-9a-f]{64}$/, "A SHA-256 is 64 hexadecimal digits, in small letters."));
const bytes = z.int().check(z.positive());
const rights = z.enum(["cleared", "temp", "unknown"]);
/** ALM's own voice ids, each with this model's name for one of its voices. */
const voices = z.record(z.string().check(z.regex(/^[a-z]{2}_[a-z]+$/, "A voice id looks like af_heart.")), words);
/** Kokoro has a file for each voice, so there the model's name for one is also the name of a file. */
const hasFileNames = z.refine<{ adapter: string; voices: Record<string, string> }>(
  ({ adapter, voices: own }) => adapter !== "kokoro" || Object.values(own).every((one) => /^\w+(?:[.+-]\w+)*$/.test(one)),
  { path: ["voices"], error: "For kokoro a voice has to be the name of its file, such as af_heart." },
);
const license = z.strictObject({ name: words, url });

const single = z.strictObject({ path, url, bytes, sha256 });
/** The name of a file in an archive. `tar` must not take it for an option or a pattern, and it must not lead out of the folder. */
const member = z.string().check(z.refine(isSafeMember, "This has to be the plain path of a file in the archive."));
/** An archive, and what is taken out of it: the name in there, and its path here. */
const archive = z.strictObject({ url, bytes, sha256, take: z.record(member, path), unpackedBytes: bytes });

const build = z.strictObject({
  files: z.array(z.union([single, archive])),
  /** Only where they differ on this system. */
  version: z.optional(version),
  license: z.optional(license),
  source: z.optional(url),
});

const common = {
  id,
  version,
  name: words,
  description: words,
  recommended: z._default(z.boolean(), false),
  /** Other entries that have to be here too. */
  requires: z._default(z.array(id), []),
  license,
  /** The page it comes from, which leads to its source code when the license asks for that. */
  source: z.optional(url),
  /** To say wherever a person sees what they have. */
  attribution: z.optional(words),
  platforms: z.partialRecord(z.enum([...PLATFORMS, "any"]), build),
};

const catalogFile = z.strictObject({
  version: z.literal(1),
  entries: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({ ...common, kind: z.literal("tool") }),
      z.strictObject({ ...common, kind: z.literal("phonemes"), adapter: z.literal("espeak") }),
      z.strictObject({ ...common, kind: z.literal("tts"), adapter: z.enum(TTS_ADAPTERS), outputRights: rights, voices: z._default(voices, {}) }).check(hasFileNames),
      z.strictObject({ ...common, kind: z.literal("stt"), adapter: z.enum(STT_ADAPTERS) }),
    ]),
  ),
});

const customFile = z.union([
  z.strictObject({ path, file: z.string().check(z.refine((one) => isAbsolute(one), "This has to be the whole path of the file.")), sha256: z.optional(sha256) }),
  // Whoever hosts a file can change it, so its checksum has to come with the address.
  z.strictObject({ path, url, sha256, bytes: z.optional(bytes) }),
]);
const custom = {
  id,
  version,
  name: words,
  description: z._default(words, "Added on this computer."),
  license: z._default(words, "Unknown"),
  files: z.array(customFile).check(z.minLength(1)),
};
const customModel = z.discriminatedUnion("kind", [
  // Nobody but the person who added it knows what its sounds may be used for. Until they say, not for a public film.
  z.strictObject({ ...custom, kind: z.literal("tts"), adapter: z.enum(["kokoro", "piper-onnx"]), outputRights: z._default(rights, "temp"), voices: z._default(voices, {}) }).check(hasFileNames),
  z.strictObject({ ...custom, kind: z.literal("stt"), adapter: z.enum(STT_ADAPTERS) }),
]);
const customFileList = z.strictObject({ version: z.literal(1), models: z.array(z.unknown()) });

// ---------------------------------------------------------------------------------------------
// The catalog of one computer
// ---------------------------------------------------------------------------------------------

export type OutputRights = z.infer<typeof rights>;
export type Archive = z.infer<typeof archive>;
export type Download = Archive | { path: string; url: string; sha256: string; bytes?: number | undefined };
export type LocalFile = { path: string; file: string; sha256?: string | undefined };
export type ToolFile = Download | LocalFile;

type Shared = {
  id: string;
  version: string;
  name: string;
  description: string;
  recommended: boolean;
  requires: readonly string[];
  license: { name: string; url?: string };
  source?: string | undefined;
  attribution?: string | undefined;
  /** Whether a person added it on this computer. */
  custom: boolean;
  files: readonly ToolFile[];
  /** How many bytes there are to download, as far as anybody knows. */
  size: number;
};
export type TtsEntry = Shared & {
  kind: "tts";
  adapter: TtsAdapterName;
  /** Goes on every sound it makes. `temp` keeps that sound out of a public film. */
  outputRights: OutputRights;
  voices: Readonly<Record<string, string>>;
};
export type SttEntry = Shared & { kind: "stt"; adapter: SttAdapterName };
/** Something ALM can use, as it is on one system. */
export type CatalogEntry = (Shared & { kind: "tool" }) | (Shared & { kind: "phonemes"; adapter: "espeak" }) | TtsEntry | SttEntry;

export type Catalog = {
  entries: readonly CatalogEntry[];
  /** What is wrong with models that somebody added, a sentence each. The others still work. */
  problems: readonly string[];
};

export type Where = { folder?: string | undefined; platform?: Platform | undefined };

/** Everything this computer can use: what ALM knows, and what a person added. */
export async function loadCatalog({ folder = toolsFolder(), platform = thisPlatform() }: Where = {}): Promise<Catalog> {
  const { entries, problems } = await readCustom(join(folder, CUSTOM_MODELS));
  return { entries: [...ownCatalog(platform), ...entries], problems };
}

/** What ALM knows itself, without what a person added. */
export const ownCatalog = (platform = thisPlatform()): CatalogEntry[] => readCurated(curated, platform);

/** ALM's own list, as it is on one system. It comes with the app, so a mistake in it is a bug, and this throws. */
export function readCurated(list: unknown, platform: Platform | undefined): CatalogEntry[] {
  return catalogFile.parse(list).entries.flatMap(({ platforms, ...entry }) => {
    const here = (platform && platforms[platform]) ?? platforms.any;
    if (!here) return [];
    const { files, version: number = entry.version, license: terms = entry.license, source = entry.source } = here;
    return [{ ...entry, version: number, license: terms, source, files, custom: false, size: sizeOf(files) }];
  });
}

async function readCustom(path: string): Promise<Catalog> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? undefined : ""));
  if (text === undefined) return { entries: [], problems: [] };
  const list = customFileList.safeParse(parseJson(text), inWords);
  if (!list.success) return { entries: [], problems: [`${CUSTOM_MODELS} can't be read. ${explain(list.error.issues)}`] };
  const entries: CatalogEntry[] = [];
  const problems: string[] = [];
  // Also those for other systems. The same id would be something else there.
  const taken = new Set(curated.entries.map((one) => one.id));
  for (const [index, model] of list.data.models.entries()) {
    const read = customModel.safeParse(model, inWords);
    const problem = read.success ? whatIsWrong(read.data, taken) : explain(read.error.issues);
    if (read.success && !problem) {
      const { license: terms, ...entry } = read.data;
      taken.add(entry.id);
      const requires = entry.kind === "tts" ? [PHONEMIZER] : [];
      entries.push({ ...entry, license: { name: terms }, requires, recommended: false, custom: true, size: sizeOf(entry.files) });
    } else problems.push(`Model ${index + 1} in ${CUSTOM_MODELS} can't be used. ${problem}`);
  }
  return { entries, problems };
}

function whatIsWrong(model: z.infer<typeof customModel>, taken: ReadonlySet<string>): string | undefined {
  if (taken.has(model.id)) return `There already is one called ${model.id}.`;
  const paths = model.files.map((file) => file.path);
  if (new Set(paths.map((one) => one.toLowerCase())).size < paths.length) return "Two of its files have the same path.";
  const missing = NEEDED_FILES[model.adapter].filter((one) => !paths.includes(one));
  if (missing.length > 0) return `For ${model.adapter} it needs a file with the path ${missing.join(" and one with ")}.`;
  if (model.adapter === "kokoro") {
    const own = Object.values(model.voices);
    const silent = (own.length > 0 ? own : ["af_heart"]).map((one) => `voices/${one}.bin`).find((one) => !paths.includes(one));
    if (silent) return `For kokoro it needs a file for each voice, and there is none with the path ${silent}.`;
  }
  return undefined;
}

const sizeOf = (files: readonly ToolFile[]): number => files.reduce((sum, file) => sum + ("url" in file ? (file.bytes ?? 0) : 0), 0);

/** The small Zod says no more than "Invalid input" by itself. */
const inWords = { error: z.locales.en().localeError };

/** What is wrong and where. Of several shapes that something could have, it goes by the one that is closest. */
function explain(issues: readonly z.core.$ZodIssue[], under: readonly PropertyKey[] = []): string {
  return issues
    .map((issue) => {
      const at = [...under, ...issue.path];
      const closest = issue.code === "invalid_union" ? issue.errors.toSorted((a, b) => a.length - b.length)[0] : undefined;
      return closest?.length ? explain(closest, at) : `${at.length > 0 ? `${at.join(".")}: ` : ""}${issue.message.replace(/[^.]$/, "$&.")}`;
    })
    .join(" ");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isSafeMember(name: string): boolean {
  // A colon is a drive on Windows.
  return !/^-|[\\*?[\]:\p{Cc}]/u.test(name) && name.split("/").every((part) => !["", ".", ".."].includes(part));
}

/** Plain http is only for this computer itself. */
export function isSafeAddress(address: string): boolean {
  const parsed = URL.parse(address);
  return parsed?.protocol === "https:" || (parsed?.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname));
}
