import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** The same id for the same thing on every device and after every reload, so it is only made once. It sorts by the time in `after`. */
export function steadyId(after: string, name: string): string {
  const hash = bytesToHex(sha256(utf8ToBytes(`${after}/${name}`)));
  return `${after.slice(0, 13)}-7${hash.slice(0, 3)}-8${hash.slice(3, 6)}-${hash.slice(6, 18)}`;
}
