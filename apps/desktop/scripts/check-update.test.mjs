import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { test } from "node:test";
import { checkFeed, checkUpdate } from "./check-update.mjs";

const wrap = (...lines) => Buffer.from(`${lines.join("\n")}\n`).toString("base64");

/** A key as `tauri signer generate` writes it, and a way to sign as `tauri signer sign` does. */
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    pubkey: wrap("untrusted comment: key", Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")),
    sign(archive, version) {
      const own = sign(null, createHash("blake2b512").update(archive).digest(), privateKey);
      const comment = `timestamp:1\tfile:a.app.tar.gz\tversion:${version}`;
      const both = sign(null, Buffer.concat([own, Buffer.from(comment)]), privateKey);
      return wrap("untrusted comment: s", Buffer.concat([Buffer.from("ED"), id, own]).toString("base64"), `trusted comment: ${comment}`, both.toString("base64"));
    },
  };
}

test("passes only what the installed app would accept", () => {
  const key = signer();
  const archive = randomBytes(5000);
  const good = { archive, signature: key.sign(archive, "0.2.0"), version: "0.2.0", pubkey: key.pubkey };
  checkUpdate(good);
  assert.throws(() => checkUpdate({ ...good, pubkey: signer().pubkey }), /another key/);
  assert.throws(() => checkUpdate({ ...good, archive: Buffer.concat([archive, Buffer.from("x")]) }), /does not match/);
  assert.throws(() => checkUpdate({ ...good, version: "0.3.0" }), /does not name/);
  const text = Buffer.from(good.signature, "base64").toString().replace("version:0.2.0", "version:0.3.0");
  assert.throws(() => checkUpdate({ ...good, version: "0.3.0", signature: Buffer.from(text).toString("base64") }), /comment was changed/);
});

const VERSIONS = ["0.2.0-beta.1", "0.1.1-nightly.20261225.42"];
for (const version of VERSIONS) test(`a feed has all five kinds of app, each with its own signed archive of ${version}`, () => {
  const key = signer();
  const names = {
    "windows-x86_64": `alm_${version}_windows_x86_64-setup.exe`,
    "darwin-aarch64": `alm_${version}_macos_aarch64.app.tar.gz`,
    "darwin-x86_64": `alm_${version}_macos_x86_64.app.tar.gz`,
    "linux-x86_64": `alm_${version}_linux_x86_64.AppImage`,
    "linux-x86_64-deb": `alm_${version}_linux_x86_64.deb`,
  };
  const archives = Object.fromEntries(Object.values(names).map((name) => [name, randomBytes(500)]));
  const base = `https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases/download/v${version}`;
  const platforms = Object.fromEntries(Object.entries(names).map(([platform, name]) => [platform, { url: `${base}/${name}`, signature: key.sign(archives[name], version) }]));
  const check = (changed, feed = {}) => checkFeed({ feed: { version, platforms: { ...platforms, ...changed }, ...feed }, version, pubkey: key.pubkey, read: (name) => archives[name] });
  check({});

  const [mac, intel] = [platforms["darwin-aarch64"], platforms["darwin-x86_64"]];
  assert.throws(() => check({}, { version: "0.2.0" }), /offers 0\.2\.0/);
  const other = version.replace(/\d+$/, "9");
  assert.throws(() => check({}, { version: other }), new RegExp(`offers ${other}`));
  assert.throws(() => check({ "darwin-aarch64": { ...platforms["darwin-aarch64"], signature: key.sign(archives[names["darwin-aarch64"]], other) } }), /does not name/);
  assert.throws(() => check({ "linux-aarch64": platforms["linux-x86_64"] }), /The feed is for/);
  const { "linux-x86_64-deb": _, ...four } = platforms;
  assert.throws(() => check({}, { platforms: four }), /The feed is for/);
  assert.throws(() => check({ "darwin-aarch64": intel }), /darwin-aarch64 would download/);
  assert.throws(() => check({ "darwin-aarch64": { ...mac, signature: intel.signature } }), /macos_aarch64\.app\.tar\.gz: The signature does not match/);
  assert.throws(() => check({ "darwin-aarch64": { ...mac, signature: signer().sign(archives[names["darwin-aarch64"]], version) } }), /another key/);
  for (const url of [mac.url.replace(`v${version}`, "v0.1.0"), mac.url.replace("https", "http"), mac.url.replace("github.com", "evil.test"), mac.url.replace("alm_", "alm%20"), mac.url.replace(/^.*\/v[^/]*/, "https://raw.githubusercontent.com/spaghettisoft-hq/artificial-light-and-meatballs/feeds")]) {
    assert.throws(() => check({ "darwin-aarch64": { ...mac, url } }), /would download/, url);
  }
});
