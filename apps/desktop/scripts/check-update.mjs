#!/usr/bin/env node
// Checks an update the way an installed app will, before anyone can download it. A release signed
// with the wrong key would leave every copy unable to update.
//
//   node check-update.mjs <archive> <signature file> <version>
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The last bytes of a line of base64, in the layout minisign gives keys and signatures. */
const line = (text, number) => Buffer.from(text.split("\n")[number], "base64");
const unwrap = (text) => Buffer.from(text.trim(), "base64").toString();

/** Throws unless `signature` is this key's, for this archive, naming this version. */
export function checkUpdate({ archive, signature, version, pubkey }) {
  const key = line(unwrap(pubkey), 1);
  const text = unwrap(signature);
  const own = line(text, 1);
  const comment = text.split("\n")[2].replace(/^trusted comment: /, "");
  const ed25519 = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]), format: "der", type: "spki" });
  if (!own.subarray(2, 10).equals(key.subarray(2, 10))) throw new Error("The signature is from another key than the one in the app");
  const whole = own.subarray(0, 2).toString() === "ED" ? createHash("blake2b512").update(archive).digest() : archive;
  if (!verify(null, whole, ed25519, own.subarray(10))) throw new Error("The signature does not match the archive");
  if (!verify(null, Buffer.concat([own.subarray(10), Buffer.from(comment)]), ed25519, line(text, 3))) throw new Error("The signature's comment was changed");
  if (!comment.split("\t").includes(`version:${version}`)) throw new Error(`The signature does not name version ${version}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [archive, signature, version] = process.argv.slice(2);
  const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  checkUpdate({
    archive: readFileSync(archive),
    signature: readFileSync(signature, "utf8"),
    version,
    pubkey: config.plugins.updater.pubkey,
  });
}
