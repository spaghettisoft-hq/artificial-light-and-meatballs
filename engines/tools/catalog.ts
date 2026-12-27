import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import * as z from "zod/mini";
import curated from "./catalog.json" with { type: "json" };
import { AUDIO_TASKS, type AudioTask, type Controls, type Hardware, isTier, type License, type Machine, mayRecommend, type Runtime, RUNTIMES, whatIsWrongWithControls } from "../audio/manifest.ts";
import { PACKS } from "../audio/packs.ts";
import { type Platform, PLATFORMS, thisPlatform, toolsFolder } from "./folder.ts";

/** Models a person added themselves. It sits in the tools folder, and ALM only reads it. */
export const CUSTOM_MODELS = "custom-models.json";

/** What an adapter asks of the models it runs. It is data like the models, so a model for a known one takes one more entry and no code. */
export type AdapterRow = {
  kind: AudioTask;
  runtime: Runtime;
  /** What a model's files are called here, so that the adapter finds them. */
  files: readonly string[];
  /** Other entries that its models need, unless a model says so itself. */
  requires: readonly string[];
  /** It says a few sentences at a time. Any other one gets the whole line, because it acts better when it knows how a line goes on. */
  sentences: boolean;
  /** Whether a person can add a model for it. */
  custom: boolean;
};

// ---------------------------------------------------------------------------------------------
// The parts of an entry
// ---------------------------------------------------------------------------------------------

const words = z.string().check(z.trim(), z.minLength(1));
/** What an id can't be: two words that mean something else in a selection, and what lies next to the models' folders. */
const RESERVED_IDS = ["recommended", "none", "selection.json", CUSTOM_MODELS, PACKS];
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
/** The model's name for each of its voices. The ids of ALM's own rough voices come first in every model, and one with people of its own can add them. */
const voices = z.record(z.string().check(z.regex(/^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/, "A voice id looks like af_heart."), z.maxLength(40)), words);
/** Kokoro has a file for each voice, so there the model's name for one is also the name of a file. */
const hasFileNames = z.refine<{ adapter: string; voices: Record<string, string> }>(
  ({ adapter, voices: own }) => adapter !== "kokoro" || Object.values(own).every((one) => /^\w+(?:[.+-]\w+)*$/.test(one)),
  { path: ["voices"], error: "For kokoro a voice has to be the name of its file, such as af_heart." },
);
const license = z.strictObject({ name: words, url });
/** By its SPDX name. A model's code is often free while its weights are not, so each has one of its own. */
const spdx = z.strictObject({ spdx: words, url });
const controls = z.custom<Controls>().check((context) => {
  const problem = whatIsWrongWithControls(context.value);
  if (problem) context.issues.push({ code: "custom", input: context.value, message: problem });
});
const hardware = z.strictObject({ tiers: z.array(z.string().check(z.refine(isTier, "A tier looks like cpu, apple-silicon-16gb or gpu-vram-8gb."))).check(z.minLength(1)) });
const runtime = z.enum(RUNTIMES);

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
  codeLicense: z.optional(spdx),
  weightLicense: z.optional(spdx),
  source: z.optional(url),
  runtime: z.optional(runtime),
  hardware: z.optional(hardware),
});

const common = {
  id,
  version,
  name: words,
  description: words,
  recommended: z._default(z.boolean(), false),
  /** Other entries that have to be here too. */
  requires: z._default(z.array(id), []),
  /** The page it comes from, which leads to its source code when the license asks for that. */
  source: z.optional(url),
  /** To say wherever a person sees what they have. */
  attribution: z.optional(words),
  platforms: z.partialRecord(z.enum([...PLATFORMS, "any"]), build),
};

const adapterName = z.string().check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "An adapter has small letters, digits and dashes."), z.maxLength(40));
/** How a model runs, and what it can do. */
const model = z
  .strictObject({
    ...common,
    kind: z.enum(AUDIO_TASKS),
    adapter: adapterName,
    /** ALM's pick from before. Where it is installed it goes on working under `recommended`, and nobody else gets it that way. */
    wasRecommended: z._default(z.boolean(), false),
    /** What the program that runs it is under, and what the model itself is under. */
    codeLicense: spdx,
    weightLicense: spdx,
    outputRights: rights,
    runtime,
    hardware,
    controls: z._default(controls, {}),
    voices: z._default(voices, {}),
    sentences: z.optional(z.boolean()),
  })
  .check(
    hasFileNames,
    z.refine((one) => !one.recommended || mayRecommend(one), "ALM recommends only a model whose code and weights are each free for commercial use, and whose sounds are cleared."),
    z.refine(({ kind, voices: own, sentences }) => kind === "tts" || (Object.keys(own).length === 0 && sentences === undefined), "Only a model that speaks has voices and sentences."),
  );

const catalogFile = z.strictObject({
  version: z.literal(1),
  /** An adapter without a row asks for nothing. */
  adapters: z._default(
    z.record(
      adapterName,
      z.strictObject({ kind: z.enum(AUDIO_TASKS), runtime, files: z._default(z.array(path), []), requires: z._default(z.array(id), []), sentences: z._default(z.boolean(), false), custom: z._default(z.boolean(), true) }),
    ),
    {},
  ),
  entries: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({ ...common, license, kind: z.literal("tool") }),
      z.strictObject({ ...common, license, kind: z.literal("phonemes"), adapter: z.literal("espeak") }),
      model,
    ]),
  ),
});

const ADAPTERS: Readonly<Record<string, AdapterRow>> = catalogFile.parse(curated).adapters;
const isFor = z.refine<{ kind: AudioTask; adapter: string }>(({ kind, adapter }) => ADAPTERS[adapter]?.kind === kind && ADAPTERS[adapter].custom, { path: ["adapter"], error: "ALM has no adapter of that name for this kind of model." });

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
  adapter: adapterName,
  files: z.array(customFile).check(z.minLength(1)),
};
const customMaker = {
  ...custom,
  // Nobody but the person who added it knows what its sounds may be used for. Until they say, not for a public film.
  outputRights: z._default(rights, "temp"),
  /** Instead of what its adapter asks for. */
  requires: z.optional(z.array(id)),
  controls: z._default(controls, {}),
};
const customModel = z.discriminatedUnion("kind", [
  z.strictObject({ ...customMaker, kind: z.literal("tts"), voices: z._default(voices, {}), sentences: z.optional(z.boolean()) }).check(isFor, hasFileNames),
  z.strictObject({ ...custom, kind: z.literal("stt") }).check(isFor),
  z.strictObject({ ...customMaker, kind: z.enum(["sfx_text", "sfx_video", "music", "lipsync", "align"]) }).check(isFor),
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
/** What every audio model says about itself. */
type Model = Shared & {
  adapter: string;
  runtime: Runtime;
  hardware: Hardware;
  controls: Controls;
  /** Goes on everything it makes. `temp` keeps that out of a public film. Missing for a listener that somebody added. */
  outputRights?: OutputRights;
  codeLicense?: License;
  weightLicense?: License;
  wasRecommended: boolean;
};
export type TtsEntry = Model & { kind: "tts"; outputRights: OutputRights; voices: Readonly<Record<string, string>>; sentences: boolean };
export type SttEntry = Model & { kind: "stt" };
export type ModelEntry = TtsEntry | SttEntry | (Model & { kind: Exclude<AudioTask, "tts" | "stt"> });
/** Something ALM can use, as it is on one system. */
export type CatalogEntry = (Shared & { kind: "tool" }) | (Shared & { kind: "phonemes"; adapter: "espeak" }) | ModelEntry;
export const isModel = (entry: CatalogEntry): entry is ModelEntry => entry.kind !== "tool" && entry.kind !== "phonemes";

export type Catalog = {
  entries: readonly CatalogEntry[];
  /** What is wrong with models that somebody added, a sentence each. The others still work. */
  problems: readonly string[];
};

export type Where = { folder?: string | undefined; platform?: Platform | undefined; /** Another computer than this one, and another list than ALM's own, for a test. */ machine?: Machine | undefined; own?: readonly CatalogEntry[] | undefined };

/** Everything this computer can use: what ALM knows, and what a person added. */
export async function loadCatalog({ folder = toolsFolder(), platform = thisPlatform(), own = ownCatalog(platform) }: Where = {}): Promise<Catalog> {
  const { entries, problems } = await readCustom(join(folder, CUSTOM_MODELS));
  return { entries: [...own, ...entries], problems };
}

/** What ALM knows itself, without what a person added. */
export const ownCatalog = (platform = thisPlatform()): CatalogEntry[] => readCurated(curated, platform);

/** ALM's own list, as it is on one system. It comes with the app, so a mistake in it is a bug, and this throws. */
export function readCurated(list: unknown, platform: Platform | undefined): CatalogEntry[] {
  const { adapters, entries } = catalogFile.parse(list);
  return entries.flatMap(({ platforms, ...entry }): CatalogEntry[] => {
    const here = (platform && platforms[platform]) ?? platforms.any;
    if (!here) return [];
    const { files, version: number = entry.version, source = entry.source } = here;
    const own = { version: number, source, files, custom: false, size: sizeOf(files) };
    if (entry.kind === "tool" || entry.kind === "phonemes") return [{ ...entry, ...own, license: here.license ?? entry.license }];
    const { codeLicense = entry.codeLicense, weightLicense = entry.weightLicense, runtime: runs = entry.runtime, hardware: needs = entry.hardware } = here;
    if (entry.recommended && !mayRecommend({ codeLicense, weightLicense, outputRights: entry.outputRights })) throw new Error(`${entry.id} can't be recommended on ${platform}: it isn't free for commercial use there.`);
    const { voices: says, sentences = adapters[entry.adapter]?.sentences ?? false, kind, ...rest } = entry;
    const shared = { ...rest, ...own, codeLicense, weightLicense, runtime: runs, hardware: needs, license: { name: weightLicense.spdx, url: weightLicense.url } };
    return [kind === "tts" ? { ...shared, kind, voices: says, sentences } : { ...shared, kind }];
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
      taken.add(read.data.id);
      entries.push(customEntry(read.data));
    } else problems.push(`Model ${index + 1} in ${CUSTOM_MODELS} can't be used. ${problem}`);
  }
  return { entries, problems };
}

type CustomModel = z.infer<typeof customModel>;

/** Somebody's own model, with what its adapter asks for where it doesn't say. */
function customEntry(added: CustomModel): ModelEntry {
  const { runtime: runs, requires, sentences } = ADAPTERS[added.adapter] ?? { runtime: "cli", requires: [], sentences: false };
  const { license: terms, ...entry } = added;
  // Whoever added it knows whether their computer can run it.
  const own = { license: { name: terms }, recommended: false, wasRecommended: false, custom: true, size: sizeOf(entry.files), runtime: runs, hardware: { tiers: ["cpu"] } };
  if (entry.kind === "stt") return { ...entry, ...own, requires, controls: {} };
  const needs = { requires: entry.requires ?? requires };
  return entry.kind === "tts" ? { ...entry, ...own, ...needs, sentences: entry.sentences ?? sentences } : { ...entry, ...own, ...needs };
}

function whatIsWrong(model: CustomModel, taken: ReadonlySet<string>): string | undefined {
  if (taken.has(model.id)) return `There already is one called ${model.id}.`;
  const paths = model.files.map((file) => file.path);
  if (new Set(paths.map((one) => one.toLowerCase())).size < paths.length) return "Two of its files have the same path.";
  const missing = (ADAPTERS[model.adapter]?.files ?? []).filter((one) => !paths.includes(one));
  if (missing.length > 0) return `For ${model.adapter} it needs a file with the path ${missing.join(" and one with ")}.`;
  if (model.adapter === "kokoro" && "voices" in model) {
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
