#!/usr/bin/env node
// Checks an update the way an installed app will, before anyone can download it. A release signed
// with the wrong key would leave every copy unable to update.
//
//   node check-update.mjs <archive> <signature file> <version>
//   node check-update.mjs --feed <latest.json> <version>    all that a release offers, with the archives beside it
//
// The key is the one in `ALM_UPDATER_PUBKEY`, as when a release is built, or else the one in `tauri.conf.json`.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

const RELEASES = "https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases/download";
/** What each installed app looks for, and how the name of its archive has to end. */
const PLATFORMS = {
  "windows-x86_64": "windows_x86_64-setup.exe",
  "darwin-aarch64": "macos_aarch64.app.tar.gz",
  "darwin-x86_64": "macos_x86_64.app.tar.gz",
  "linux-x86_64": "linux_x86_64.AppImage",
  "linux-x86_64-deb": "linux_x86_64.deb",
};

/** Throws unless every installed app would take what the feed offers it. `read` gets an archive by its name. */
export function checkFeed({ feed, version, pubkey, read }) {
  if (feed.version !== version) throw new Error(`The feed offers ${feed.version}, and not ${version}`);
  const [has, needs] = [Object.keys(feed.platforms), Object.keys(PLATFORMS)].map((names) => names.sort().join(", "));
  if (has !== needs) throw new Error(`The feed is for ${has}, and not for ${needs}`);
  for (const [platform, ending] of Object.entries(PLATFORMS)) {
    const { url, signature } = feed.platforms[platform];
    const name = `alm_${version}_${ending}`;
    // The app refuses any other address: see `trusted` in src-tauri/src/updates.rs.
    if (url !== `${RELEASES}/v${version}/${name}`) throw new Error(`${platform} would download ${url}`);
    try {
      checkUpdate({ archive: read(name), signature, version, pubkey });
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const pubkey = process.env.ALM_UPDATER_PUBKEY || config.plugins.updater.pubkey;
  if (!pubkey) throw new Error("There is no key to check with. ALM_UPDATER_PUBKEY has it for a release.");
  const args = process.argv.slice(2);
  if (args[0] === "--feed") {
    const [, path, version] = args;
    checkFeed({ feed: JSON.parse(readFileSync(path, "utf8")), version, pubkey, read: (name) => readFileSync(join(dirname(path), name)) });
  } else {
    const [archive, signature, version] = args;
    checkUpdate({ archive: readFileSync(archive), signature: readFileSync(signature, "utf8"), version, pubkey });
  }
}
