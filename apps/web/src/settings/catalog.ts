import { filmers, PROVIDER } from "../production/models/models";
import { canonicalId, PROVIDERS, type ProviderInfo } from "../protocol/providers";
import { type Allowance, type Settings, settings as schema, type Vendor } from "../protocol/settings";
import type { ToolEntry, ToolsState } from "../protocol/tools";
import { DRAWERS, WRITERS } from "./connections";
import { worksOf } from "./sent";
import { type Heard, nameOf, stateOf, vendorLabel } from "./who";
import { listed, weekOf } from "./words";

export const DEFAULTS: Settings = schema.parse({});
export const DEFAULT_THEME = "studio-dark";

/** Everything the page goes by. None of it is asked for anew. */
export type Now = {
  settings: Settings;
  heard: Heard;
  allowances: Readonly<Record<string, Allowance>>;
  /** Nothing from a studio that has no tools to choose. */
  tools: ToolsState | null;
  theme: string;
  isSpliceyOn: boolean;
  /** A device without a keyboard has no key to hold. */
  hasKeys: boolean;
};

export const SECTIONS = [
  { id: "film", title: "Film setup" },
  { id: "voice", title: "Voice control" },
  { id: "accounts", title: "Accounts" },
  { id: "app", title: "App" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

const info = (id: string): ProviderInfo | undefined => PROVIDERS.get(id);
const isConnectedId = (now: Now, id: string): boolean => {
  const one = info(id);
  return one !== undefined && stateOf(one, now.heard).wasConnected;
};

/**
 * Who sits in the writers' room. A writer whose account was never connected leaves an empty seat, although the setting
 * may name them, and the setting stays as it is.
 */
export const seatsOf = (now: Now): Vendor[] => now.settings.writers.filter((vendor) => isConnectedId(now, canonicalId(vendor)));

/** Who edits, once anybody writes and they were ever connected. */
export const editorOf = (now: Now): Vendor | undefined => (seatsOf(now).length > 0 && isConnectedId(now, canonicalId(now.settings.editor)) ? now.settings.editor : undefined);

/** Who really edits. When the one that is chosen can't, the next writer does, as the studio has it. */
export const actingEditorOf = (now: Now): Vendor | undefined => editorOf(now) ?? seatsOf(now)[0];

/** Who draws the rough cut, by the id in the registry. */
export const drawerOf = (now: Now): string | undefined => (isConnectedId(now, now.settings.imagesBy) ? now.settings.imagesBy : undefined);

/** Who makes the final video. Nothing is stored for it: every shot goes to the catalog's own until somebody chooses another one for it. */
export const filmerOf = (now: Now): string | undefined => (isConnectedId(now, PROVIDER) ? PROVIDER : undefined);
export const FILMERS: readonly ProviderInfo[] = filmers.flatMap((id) => info(id) ?? []).toSorted((a, b) => Number(b.id === PROVIDER) - Number(a.id === PROVIDER));

/** The models of one kind on this computer, and the one that is chosen. */
export function modelsOf(tools: ToolsState, kind: "tts" | "stt"): { models: ToolEntry[]; chosen: ToolEntry | undefined; isNone: boolean } {
  const models = tools.entries.filter((entry) => entry.kind === kind);
  const picked = tools.selection[kind];
  const chosen = models.find(({ id, recommended }) => (picked === "recommended" ? recommended : picked === id));
  return { models, chosen, isNone: picked === "none" };
}

/** What a model that is chosen still needs. */
function modelTrouble(tools: ToolsState | null, kind: "tts" | "stt"): string | undefined {
  if (!tools) return undefined;
  const { chosen, isNone } = modelsOf(tools, kind);
  if (isNone) return undefined;
  if (!chosen) return "The model you chose isn’t on this computer any more";
  // Until the director has chosen, nothing is downloaded and nothing is wrong.
  if (!tools.decided || chosen.installed) return undefined;
  return chosen.status === "downloading" || chosen.status === "queued" ? undefined : `${chosen.name} isn’t downloaded yet`;
}

const troubleOf = (now: Now, id: string, name = nameOf(id)): string | undefined => {
  const one = info(id);
  const state = one && stateOf(one, now.heard);
  return state && !state.isAble ? `${name}: ${state.words.charAt(0).toLowerCase()}${state.words.slice(1)}` : undefined;
};

/** Whether the drawings wait for the week of whoever draws to start over. */
export function weekWait(now: Now): string | undefined {
  const drawer = drawerOf(now);
  const week = drawer ? weekOf(now.allowances[drawer]) : undefined;
  if (!week || week.left > week.floor) return undefined;
  return `Images paused until ${week.startsOver ?? "the week starts over"}`;
}

/** One setting, as search and the filters find it. Accounts are items too. */
export type Item = {
  id: string;
  section: SectionId;
  name: string;
  /** What it does, in one line. */
  about: string;
  /** Other words somebody might look for it by. */
  words: string;
  /** Names that only the studio knows, such as the models on its computer. */
  more?: (now: Now) => string;
  /** What is wrong with it right now, in a few words. */
  trouble: (now: Now) => string | undefined;
  isChanged: (now: Now) => boolean;
  /** A choice in it may cost money. */
  mayCost: boolean;
  /** What it does now sends something off this computer. */
  isOnline: (now: Now) => boolean;
  isDeviceOnly: boolean;
};

const optionNames = (all: readonly ProviderInfo[]): string => all.map(({ id }) => nameOf(id)).join(" ");
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((one, index) => one === b[index]);
const isOutside = (vendor: Vendor | string | undefined): boolean => vendor !== undefined && info(canonicalId(vendor))?.isLocal === false;
const MONEY = "money cost costs price pay paid spend budget cheap expensive";
const NEVER = () => false;
const FINE = () => undefined;

const film = (item: Omit<Item, "section" | "isDeviceOnly">): Item => ({ ...item, section: "film", isDeviceOnly: false });

export const ITEMS: readonly Item[] = [
  film({
    id: "writers",
    name: "Writers’ room",
    about: "One to three writers each draft a script",
    words: `write writing writer writers script scripts draft drafts seat seats room idea ideas llm model ai ${optionNames(WRITERS.map(({ info: one }) => one))} ${MONEY}`,
    trouble: (now) => {
      const seats = seatsOf(now);
      if (seats.length === 0) return "Add a writer";
      return seats.map((vendor) => troubleOf(now, canonicalId(vendor), vendorLabel(vendor))).find(Boolean);
    },
    isChanged: (now) => !sameList(now.settings.writers, DEFAULTS.writers),
    mayCost: true,
    isOnline: (now) => seatsOf(now).some(isOutside),
  }),
  film({
    id: "editor",
    name: "Editor",
    about: "Combines the drafts into the final script",
    words: `edit editing editor final script combine llm model ai ${optionNames(WRITERS.map(({ info: one }) => one))} ${MONEY}`,
    trouble: (now) => {
      const editor = actingEditorOf(now);
      return editor ? troubleOf(now, canonicalId(editor), vendorLabel(editor)) : undefined;
    },
    isChanged: (now) => now.settings.editor !== DEFAULTS.editor,
    mayCost: true,
    isOnline: (now) => isOutside(actingEditorOf(now)),
  }),
  film({
    id: "images",
    name: "Images",
    about: "Generates an image for each scene in the rough cut",
    words: `image images picture pictures drawing drawings draw storyboard rough cut speed fast faster slow at a time week weekly allowance limit photo photos reference ${optionNames(DRAWERS)}`,
    trouble: (now) => {
      const drawer = drawerOf(now);
      if (!drawer) return "Add an image generator";
      return troubleOf(now, drawer) ?? weekWait(now);
    },
    isChanged: (now) => now.settings.imagesBy !== DEFAULTS.imagesBy || now.settings.drawingsAtOnce !== DEFAULTS.drawingsAtOnce,
    mayCost: false,
    isOnline: (now) => isOutside(drawerOf(now)),
  }),
  film({
    id: "voices",
    name: "Voices",
    about: "Reads your script aloud in the rough cut",
    words: `voice voices speak speech sound audio read aloud tts offline local free`,
    more: (now) => namesIn(now, "tts"),
    trouble: (now) => modelTrouble(now.tools, "tts"),
    isChanged: (now) => now.settings.roughVoices !== DEFAULTS.roughVoices || (now.tools !== null && now.tools.selection.tts !== "recommended"),
    mayCost: false,
    isOnline: NEVER,
  }),
  film({
    id: "video",
    name: "Final video",
    about: "Turns approved scenes into the final video",
    words: `video final film shoot shot shots take takes clip clips render generate credits camera ${optionNames(FILMERS)} ${MONEY}`,
    trouble: (now) => (filmerOf(now) ? troubleOf(now, PROVIDER) : "Add a video generator"),
    isChanged: NEVER,
    mayCost: true,
    isOnline: (now) => filmerOf(now) !== undefined,
  }),
  {
    id: "talk",
    section: "voice",
    name: "Talk key",
    about: "Hold this key to talk",
    words: "key keyboard shortcut hotkey push to talk hold option alt command control ctrl microphone mic",
    trouble: FINE,
    isChanged: (now) => now.settings.talkKey !== DEFAULTS.talkKey,
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: false,
  },
  {
    id: "dictation",
    section: "voice",
    name: "Dictation",
    about: "Turns your speech into text",
    words: `dictation dictate speech to text stt transcribe listen microphone mic talk offline local free`,
    more: (now) => namesIn(now, "stt"),
    trouble: (now) => modelTrouble(now.tools, "stt"),
    isChanged: (now) => now.tools !== null && now.tools.selection.stt !== "recommended",
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: false,
  },
  {
    id: "splicey",
    section: "voice",
    name: "Splicey",
    about: "The assistant in the corner",
    words: "splicey assistant helper mascot agent crew hide show corner help on off",
    trouble: FINE,
    isChanged: (now) => !now.isSpliceyOn,
    mayCost: false,
    isOnline: (now) => now.isSpliceyOn,
    isDeviceOnly: true,
  },
  {
    id: "look",
    section: "app",
    name: "Appearance",
    about: "Choose a color theme",
    words: "appearance theme dark light mode color colour look scout parchment obsidian",
    trouble: FINE,
    isChanged: (now) => now.theme !== DEFAULT_THEME,
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: true,
  },
  {
    id: "downloads",
    section: "app",
    name: "Downloads",
    about: "Models and tools on this computer",
    words: `downloads download storage disk space install installed local offline model models tool tools license recommended defaults remove size music sound effects sfx foley lipsync lip sync custom-models`,
    more: (now) => namesIn(now),
    trouble: (now) => {
      const missing = now.tools?.entries.filter(({ kind, recommended, installed }) => kind === "tool" && recommended && !installed) ?? [];
      return missing.length > 0 ? `${listed(missing.map(({ name }) => name))} ${missing.length > 1 ? "are" : "is"} missing` : undefined;
    },
    isChanged: NEVER,
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: false,
  },
  {
    id: "updates",
    section: "app",
    name: "Updates",
    about: "Choose Stable or Nightly releases",
    words: "updates update version release releases channel stable nightly beta upgrade new",
    trouble: FINE,
    isChanged: (now) => now.settings.updateChannel !== DEFAULTS.updateChannel,
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: false,
  },
  {
    id: "diagnostics",
    section: "app",
    name: "Report a problem",
    about: "Export diagnostics for a bug report",
    words: "report problem bug broken crash log logs help support zip error diagnostics export",
    trouble: FINE,
    isChanged: NEVER,
    mayCost: false,
    isOnline: NEVER,
    isDeviceOnly: false,
  },
];

/** The names of the models on the studio's computer. */
const namesIn = ({ tools }: Now, kind?: ToolEntry["kind"]): string => (tools?.entries ?? []).filter((one) => kind === undefined || one.kind === kind).map(({ name }) => name).join(" ");

const DOES: Readonly<Record<string, string>> = { write: "Scripts", look: "Scripts", draw: "Images", film: "Video", speak: "Voices" };

/** What somebody is used for, in words: "Scripts, Images". */
export const usedFor = (one: ProviderInfo): string => [...new Set(worksOf(one).map((work) => DOES[work]))].join(", ");

/** An account, as an item for search and the filters. */
export function accountItem(one: ProviderInfo): Item {
  const isPaid = one.billing === "metered" || one.billing === "quoted";
  return {
    id: one.id,
    section: "accounts",
    name: nameOf(one.id),
    about: usedFor(one),
    words: [
      one.label,
      one.id === "codex" ? "codex openai gpt" : "",
      usedFor(one),
      worksOf(one).includes("write") ? "write writer script llm" : "",
      worksOf(one).includes("draw") ? "draw image picture" : "",
      worksOf(one).includes("film") ? "video film shot" : "",
      worksOf(one).includes("speak") ? "voice voices speak" : "",
      one.isLocal ? "local offline private free this computer" : "online cloud",
      one.billing === "subscription" ? "subscription plan" : "",
      one.auth.kind === "apiKey" ? "api key" : "sign in login",
      isPaid ? MONEY : "",
      "account accounts provider connect",
    ].join(" "),
    trouble: (now) => {
      const state = stateOf(one, now.heard);
      return state.wasConnected && !state.isAble ? state.words : undefined;
    },
    isChanged: NEVER,
    mayCost: isPaid,
    isOnline: (now) => !one.isLocal && stateOf(one, now.heard).wasConnected,
    isDeviceOnly: false,
  };
}

export const ACCOUNTS: readonly ProviderInfo[] = [...PROVIDERS.values()];
export const ACCOUNT_ITEMS: readonly Item[] = ACCOUNTS.map(accountItem);
export const EVERYTHING: readonly Item[] = [...ITEMS, ...ACCOUNT_ITEMS];

/** The filters below the menu, in its order. */
export const FILTERS = [
  { id: "attention", title: "Needs attention", has: (item: Item, now: Now) => item.trouble(now) !== undefined },
  { id: "changed", title: "Changed", has: (item: Item, now: Now) => item.isChanged(now) },
  { id: "money", title: "May cost money", has: (item: Item) => item.mayCost },
  { id: "online", title: "Sends data online", has: (item: Item, now: Now) => item.isOnline(now) },
  { id: "device", title: "This device only", has: (item: Item) => item.isDeviceOnly },
] as const;
export type FilterId = (typeof FILTERS)[number]["id"];

/** The items that are on this device's page at all. A phone has no talk key. */
export const shownItems = (now: Now): Item[] => EVERYTHING.filter(({ id }) => id !== "talk" || now.hasKeys);

/** A word as somebody types it, and the same word as a setting may have it: "pictures" finds "picture". */
const stems = (word: string): string[] => [word, word.replace(/(ies)$/, "y"), word.replace(/(es|s|ing|ed)$/, "")].filter((one) => one.length >= 2);

/** Whether every word that was typed is somewhere in the item, in its name, what it does or the words it goes by. */
export function isFound(item: Item, query: string, now: Now): boolean {
  const words = query.toLowerCase().replaceAll("’", "'").split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const text = `${item.name} ${item.about} ${item.words} ${item.more?.(now) ?? ""}`.toLowerCase().replaceAll("’", "'");
  return words.every((word) => stems(word).some((stem) => text.includes(stem)));
}

export const search = (items: readonly Item[], query: string, now: Now): Item[] => items.filter((item) => isFound(item, query, now));
