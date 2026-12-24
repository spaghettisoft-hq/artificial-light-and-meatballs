import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { test } from "node:test";
import { checkUpdate } from "./check-update.mjs";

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
