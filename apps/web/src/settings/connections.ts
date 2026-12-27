import { money } from "../protocol/credits";
import { canWrite, isFreeDrawer, PROVIDERS, type ProviderInfo, writtenName } from "../protocol/providers";
import { type ProviderCap, type Vendor, VENDORS } from "../protocol/settings";
import type { Connections } from "../store/providers";
import type { Standing } from "./words";

/** Everybody who can write, by the name the settings have for them: first the three that every studio starts with. */
export const WRITERS: readonly { vendor: Vendor; info: ProviderInfo }[] = [...PROVIDERS.values()]
  .filter(canWrite)
  .map((info) => ({ vendor: writtenName(info.id), info }))
  .toSorted((a, b) => seat(a.vendor) - seat(b.vendor));

function seat(vendor: Vendor): number {
  const at = VENDORS.findIndex((each) => each === vendor);
  return at < 0 ? VENDORS.length : at;
}

/** Everybody who can draw a rough cut: for nothing, or on a subscription. */
export const DRAWERS: readonly ProviderInfo[] = [...PROVIDERS.values()].filter(({ id }) => isFreeDrawer(id));

/** The most that write one film. */
export const MOST_WRITERS = 3;

export const capOf = ({ caps }: Connections, id: string): ProviderCap | undefined => caps.find(({ provider }) => provider === id);
export const hasKey = ({ secrets }: Connections, { auth }: ProviderInfo): boolean => auth.slot !== undefined && secrets?.connected[auth.slot] === true;

/** What an API that is paid by use still needs before it may write, or nothing when it is ready. Somebody else needs nothing here. */
export function missingFor(info: ProviderInfo, connections: Connections): string | undefined {
  if (info.billing !== "metered") return undefined;
  if (!hasKey(connections, info)) return "Needs an API key first";
  return (capOf(connections, info.id)?.capHundredths ?? 0) > 0 ? undefined : "Needs a monthly cap first";
}

/** How it is with an API in few words, for its name in the credits. The worker only knows of one that has its key. */
export function standingOfApi(info: ProviderInfo, connections: Connections, heard: Standing): Standing {
  const missing = missingFor(info, connections);
  if (missing !== undefined) return { tone: "quiet", words: missing, isAble: false };
  const cap = capOf(connections, info.id);
  if (cap && cap.remainingHundredths <= 0) return { tone: "attention", words: "The cap for this month is used up", isAble: false };
  return heard.words === "Nothing heard yet" ? { tone: "done", words: "Connected", isAble: true } : heard;
}

/** "$1.23 spent and $0.40 set aside. $18.37 of $20.00 is left this month." */
export function monthLine({ unit, capHundredths, spentHundredths, reservedHundredths, remainingHundredths }: ProviderCap): string {
  const spent = `${money(unit, spentHundredths)} spent${reservedHundredths > 0 ? ` and ${money(unit, reservedHundredths)} set aside` : ""}`;
  return capHundredths === null ? `${spent} this month. Nothing more goes out without a cap.` : `${spent}. ${money(unit, remainingHundredths)} of ${money(unit, capHundredths)} is left this month.`;
}

/** What somebody typed as an amount, in hundredths. Nothing when it is no amount. */
export function hundredthsIn(text: string): number | undefined {
  const plain = text.trim().replace(/^\$\s*/, "").replaceAll(",", "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(plain)) return undefined;
  return Math.round(Number(plain) * 100);
}

/** ALM's own app on Windows says so, and a browser there does too. */
export function isWindows(): boolean {
  return document.documentElement.dataset.shell === "windows" || /Win/.test(navigator.platform) || /Windows/.test(navigator.userAgent);
}
