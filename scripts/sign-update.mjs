#!/usr/bin/env node
// Signs what installed copies download, as `tauri signer sign` does, with nothing but Node. The release workflow has the
// updater's private key in only one job, and that one installs no package and runs nothing that was built.
//
//   node scripts/sign-update.mjs <archive> <version> [--out <signature file>]
//   node scripts/sign-update.mjs --generate <file>    a pair to throw away, in <file> and <file>.pub, with no password
//
// The key comes from `TAURI_SIGNING_PRIVATE_KEY` and its password from `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and never from the
// command line, where every program of this computer could read it. Neither is ever part of an error.
//
// The layout is minisign's. Tauri wraps each file of it in base64 once more. A secret key is 158 bytes:
//
//   "Ed", "Sc" or two zeros, "B2", salt (32), opslimit (8), memlimit (8), and then id (8), seed (32), public key (32), checksum (32)
//
// With "Sc", the last four are mixed with a stream that scrypt makes from the password. Tauri always writes "Sc", also when the
// password is empty.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scryptSync, sign } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isNewer } from "./set-version.mjs";

const COMMENT = "untrusted comment: ";
const SECRET_BYTES = 158;
/** What DER has before the 32 bytes of an Ed25519 key. */
const [PRIVATE_DER, PUBLIC_DER] = ["302e020100300506032b657004220420", "302a300506032b6570032100"].map((hex) => Buffer.from(hex, "hex"));
/** libsodium's own limits for its most careful setting. A key that asks for more is damaged, and would take all the memory. */
const [MOST_OPS, MOST_MEMORY] = [2n ** 25n, 2n ** 30n];

const wrap = (...lines) => Buffer.from(`${lines.join("\n")}\n`).toString("base64");
/** Node leaves out whatever isn't base64, so this looks first. */
const decode = (text) => (/^[A-Za-z\d+/]+={0,2}$/.test(text) ? Buffer.from(text, "base64") : Buffer.alloc(0));

const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const MIXES = [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15], [0, 5, 10, 15], [1, 6, 11, 12], [2, 7, 8, 13], [3, 4, 9, 14]];

/**
 * BLAKE2b (RFC 7693) with a digest of `length` bytes. Node only has the one of 64, and the first 32 of those are something
 * else. It takes one block, which is more than a key has.
 */
export function blake2b(bytes, length) {
  if (bytes.length > 128) throw new Error("This only hashes up to 128 bytes.");
  const block = Buffer.concat([bytes, Buffer.alloc(128 - bytes.length)]);
  const words = Array.from({ length: 16 }, (_, index) => block.readBigUInt64LE(index * 8));
  const state = IV.map((word, index) => (index === 0 ? word ^ 0x01010000n ^ BigInt(length) : word));
  const v = [...state, ...IV];
  v[12] ^= BigInt(bytes.length);
  v[14] = BigInt.asUintN(64, ~v[14]);
  const turn = (word, by) => BigInt.asUintN(64, (word >> by) | (word << (64n - by)));
  for (let round = 0; round < 12; round += 1) {
    const order = SIGMA[round % 10];
    for (const [index, [a, b, c, d]] of MIXES.entries()) {
      for (const [word, first, second] of [[words[order[index * 2]], 32n, 24n], [words[order[index * 2 + 1]], 16n, 63n]]) {
        v[a] = BigInt.asUintN(64, v[a] + v[b] + word);
        v[d] = turn(v[d] ^ v[a], first);
        v[c] = BigInt.asUintN(64, v[c] + v[d]);
        v[b] = turn(v[b] ^ v[c], second);
      }
    }
  }
  const digest = Buffer.alloc(64);
  state.forEach((word, index) => digest.writeBigUInt64LE(word ^ v[index] ^ v[index + 8], index * 8));
  return digest.subarray(0, length);
}

/** What scrypt needs for the two limits of a key. It is `pickparams` of libsodium, which minisign goes by. */
export function scryptParameters(opslimit, memlimit) {
  if (opslimit > MOST_OPS || memlimit > MOST_MEMORY) throw new Error("The updater's private key is damaged: nobody asks for so much work.");
  const ops = opslimit < 32768n ? 32768n : opslimit;
  const isShort = ops < memlimit / 32n;
  const most = isShort ? ops / 32n : memlimit / 1024n;
  let log = 1n;
  while (2n ** log <= most / 2n) log += 1n;
  const [N, r, p] = [Number(2n ** log), 8, isShort ? 1 : Number(ops / 4n / 2n ** log / 8n)];
  if (p < 1) throw new Error("The updater's private key is damaged: its limits make no sense.");
  // Node allows 32 MiB by itself, and OpenSSL needs a little more than the 32 MiB of a usual key.
  return { N, r, p, maxmem: 128 * r * (N + p + 2) };
}

/** Reads a secret key, as Tauri writes it or as the two lines of minisign inside of that. */
export function readKey(text, password = "") {
  const plain = text.trim().startsWith(COMMENT) ? text.trim() : decode(text.replace(/\s/g, "")).toString();
  const [comment, encoded = "", ...rest] = plain.trim().split(/\r?\n/);
  const bytes = decode(encoded.trim());
  if (!comment.startsWith(COMMENT) || rest.length > 0 || bytes.length !== SECRET_BYTES) throw new Error("TAURI_SIGNING_PRIVATE_KEY is no secret key of Tauri or minisign.");
  const [algorithm, lock, checksum] = [0, 2, 4].map((at) => bytes.toString("latin1", at, at + 2));
  const isLocked = lock === "Sc";
  if (algorithm !== "Ed" || checksum !== "B2" || !(isLocked || lock === "\0\0")) throw new Error("The updater's private key is of a kind that nobody here knows.");
  const body = Buffer.from(bytes.subarray(54));
  if (isLocked) {
    const stream = scryptSync(password, bytes.subarray(6, 38), body.length, scryptParameters(bytes.readBigUInt64LE(38), bytes.readBigUInt64LE(46)));
    for (const [index, byte] of stream.entries()) body[index] ^= byte;
  }
  const [id, seed, raw, sum] = [body.subarray(0, 8), body.subarray(8, 40), body.subarray(40, 72), body.subarray(72)];
  if (!blake2b(Buffer.concat([bytes.subarray(0, 2), body.subarray(0, 72)]), 32).equals(sum)) {
    throw new Error(isLocked ? "TAURI_SIGNING_PRIVATE_KEY_PASSWORD is not the password of the updater's private key, or the key is damaged." : "The updater's private key is damaged.");
  }
  const privateKey = createPrivateKey({ key: Buffer.concat([PRIVATE_DER, seed]), format: "der", type: "pkcs8" });
  if (!createPublicKey(privateKey).export({ format: "der", type: "spki" }).equals(Buffer.concat([PUBLIC_DER, raw]))) throw new Error("The updater's private key is damaged: its two halves are of different keys.");
  return { id, raw, privateKey };
}

export function keyFromEnvironment(env = process.env) {
  if (!env.TAURI_SIGNING_PRIVATE_KEY) throw new Error("TAURI_SIGNING_PRIVATE_KEY has no key to sign with.");
  return readKey(env.TAURI_SIGNING_PRIVATE_KEY, env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD);
}

/** The public half of a key, as `ALM_UPDATER_PUBKEY` has it. */
export function publicKeyOf({ id, raw }) {
  return wrap(`${COMMENT}minisign public key: ${Buffer.from(id).reverse().toString("hex").toUpperCase()}`, Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64"));
}

/** The signature of the bytes in `archive`, which says that they are the file `name` of this version. */
export function signArchive({ archive, name, version, key, now = Date.now() }) {
  // It throws when that is no version.
  isNewer(version, version);
  // The app looks for `version:` between tabs, so nothing else here may bring one along.
  if (!name || name === "." || name === ".." || /[/\\\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) throw new Error(`${JSON.stringify(name)} is no name of a file.`);
  const own = sign(null, createHash("blake2b512").update(archive).digest(), key.privateKey);
  const comment = `timestamp:${Math.floor(now / 1000)}\tfile:${name}\tversion:${version}`;
  const both = sign(null, Buffer.concat([own, Buffer.from(comment)]), key.privateKey);
  return wrap(`${COMMENT}signature from tauri secret key`, Buffer.concat([Buffer.from("ED"), key.id, own]).toString("base64"), `trusted comment: ${comment}`, both.toString("base64"));
}

/** A new pair, whose secret half has no password. */
export function generateKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const raw = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  const id = randomBytes(8);
  const signed = Buffer.concat([Buffer.from("Ed"), id, seed, raw]);
  const secret = Buffer.concat([Buffer.from("Ed\0\0B2"), Buffer.alloc(48), signed.subarray(2), blake2b(signed, 32)]);
  return { secret: wrap(`${COMMENT}minisign secret key without a password`, secret.toString("base64")), pubkey: publicKeyOf({ id, raw }) };
}

function main() {
  const usage = "Usage: node scripts/sign-update.mjs <archive> <version> [--out <signature file>], or --generate <file>";
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, generate: { type: "string" } } });
  if (values.generate !== undefined) {
    if (!values.generate || values.out !== undefined || positionals.length > 0) throw new Error(usage);
    const { secret, pubkey } = generateKey();
    // Never over a key that is there, because that may be the only one.
    writeFileSync(values.generate, secret, { flag: "wx", mode: 0o600 });
    writeFileSync(`${values.generate}.pub`, pubkey, { flag: "wx" });
    return;
  }
  const [archive, version] = positionals;
  if (positionals.length !== 2) throw new Error(usage);
  const name = basename(archive);
  const out = values.out ?? `${archive}.sig`;
  writeFileSync(out, signArchive({ archive: readFileSync(archive), name, version, key: keyFromEnvironment() }));
  console.log(`Signed ${name} as version ${version}.`);
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
