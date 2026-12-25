import { LOOPBACK } from "./types.ts";

/** Whether a key and a script may go there: anywhere over https, and over plain http only on this machine. */
export function isSafeBaseUrl(address: string): boolean {
  const url = URL.parse(address);
  // `search` and `hash` are empty for an address that only ends in `?` or `#`, and what is put after those goes nowhere.
  if (!url || url.username || url.password || /[?#]/.test(address) || address.endsWith("/")) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}
