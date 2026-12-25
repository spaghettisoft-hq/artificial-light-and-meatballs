import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkUpdate } from "../apps/desktop/scripts/check-update.mjs";
import { blake2b, generateKey, publicKeyOf, readKey, scryptParameters, signArchive } from "./sign-update.mjs";

const VERSION = "0.1.1-nightly.20261225.42";
const PASSWORD = "Ann O'Neil's \u{1F39E}";
const [OPS, MEMORY] = [1_048_576n, 33_554_432n];

const bytesOf = (secret) => Buffer.from(Buffer.from(secret, "base64").toString().split("\n")[1], "base64");
const textOf = (bytes) => `untrusted comment: rsign encrypted secret key\n${bytes.toString("base64")}\n`;
const wrapped = (bytes) => Buffer.from(textOf(bytes)).toString("base64");

/** Puts a password on a key, as `tauri signer generate` does. These numbers are for the limits that Tauri writes. */
function locked(secret, password) {
  const bytes = bytesOf(secret);
  bytes.write("Sc", 2, "latin1");
  randomBytes(32).copy(bytes, 6);
  bytes.writeBigUInt64LE(OPS, 38);
  bytes.writeBigUInt64LE(MEMORY, 46);
  const stream = scryptSync(password, bytes.subarray(6, 38), 104, { N: 32_768, r: 8, p: 1, maxmem: 2 ** 26 });
  stream.forEach((byte, index) => (bytes[54 + index] ^= byte));
  return bytes;
}

/** What it throws, which has nothing in it that nobody may see. */
function refusal(text, password) {
  try {
    readKey(text, password);
  } catch ({ message, stack }) {
    for (const secret of [text.trim(), text.trim().split("\n").at(-1), password]) if (secret) assert.ok(!`${message}${stack}`.includes(secret));
    return message;
  }
  return assert.fail("It took the key.");
}

describe("the hash of a key", () => {
  it("is BLAKE2b, with any length", () => {
    // From RFC 7693's own algorithm, by Python's hashlib.
    assert.equal(blake2b(Buffer.from("abc"), 32).toString("hex"), "bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319");
    for (const size of [0, 1, 74, 127, 128]) {
      const bytes = randomBytes(size);
      assert.deepEqual(blake2b(bytes, 64), createHash("blake2b512").update(bytes).digest(), `${size} bytes`);
    }
    assert.throws(() => blake2b(randomBytes(129), 32), /up to 128/);
  });
});

describe("the updater's key", () => {
  it("gives scrypt the numbers that libsodium does", () => {
    const [N, r, p] = [2 ** 15, 8, 1];
    assert.deepEqual(scryptParameters(OPS, MEMORY), { N, r, p, maxmem: 128 * r * (N + p + 2) });
    const short = ([ops, memory]) => {
      const { N: work, p: lanes } = scryptParameters(ops, memory);
      return [Math.log2(work), lanes];
    };
    assert.deepEqual(short([2n ** 25n, 2n ** 30n]), [20, 1], "minisign's own keys");
    assert.deepEqual(short([524_288n, 16_777_216n]), [14, 1], "libsodium's setting for logins");
    assert.deepEqual(short([1n, 2n ** 30n]), [10, 1], "never less than libsodium's least");
    assert.deepEqual(short([2n ** 25n, 16_777_216n]), [14, 64]);
    for (const [ops, memory] of [[2n ** 26n, MEMORY], [OPS, 2n ** 31n], [2n ** 64n - 1n, 2n ** 64n - 1n]]) assert.throws(() => scryptParameters(ops, memory), /damaged/);
  });

  it("signs with and without a password, in either of the two layouts", () => {
    const { secret, pubkey } = generateKey();
    const archive = randomBytes(5000);
    for (const [name, text, password] of [
      ["no password", secret, undefined],
      ["no password, in two lines", textOf(bytesOf(secret)), ""],
      ["a password", wrapped(locked(secret, PASSWORD)), PASSWORD],
      ["a password, in two lines", textOf(locked(secret, PASSWORD)), PASSWORD],
      // What `tauri signer generate --password ""` writes.
      ["an empty password", wrapped(locked(secret, "")), undefined],
      ["a line that a form wrapped", `${secret.slice(0, 76)}\n${secret.slice(76)}\n`, ""],
      ["the line ends of Windows", textOf(bytesOf(secret)).replaceAll("\n", "\r\n"), ""],
    ]) {
      const key = readKey(text, password);
      assert.equal(publicKeyOf(key), pubkey, name);
      checkUpdate({ archive, signature: signArchive({ archive, name: "a.app.tar.gz", version: VERSION, key }), version: VERSION, pubkey });
    }
  });

  it("refuses a wrong password and a damaged key, and repeats neither", () => {
    const { secret } = generateKey();
    const text = wrapped(locked(secret, PASSWORD));
    for (const password of ["wrong-password", "", undefined]) assert.match(refusal(text, password), /PASSWORD is not the password/);
    const damaged = (at, byte) => {
      const bytes = bytesOf(secret);
      bytes[at] ^= byte;
      return wrapped(bytes);
    };
    for (const at of [54, 62, 94, 126, 157]) assert.equal(refusal(damaged(at, 1)), "The updater's private key is damaged.", `byte ${at}`);
    for (const at of [0, 2, 4]) assert.match(refusal(damaged(at, 1)), /a kind that nobody here knows/, `byte ${at}`);
    // Whole by its checksum, and still two halves that don't belong together.
    const mixed = bytesOf(secret);
    bytesOf(generateKey().secret).copy(mixed, 94, 94, 126);
    blake2b(Buffer.concat([mixed.subarray(0, 2), mixed.subarray(54, 126)]), 32).copy(mixed, 126);
    assert.match(refusal(wrapped(mixed)), /two halves/);
    const greedy = locked(secret, PASSWORD);
    greedy.writeBigUInt64LE(2n ** 40n, 46);
    assert.match(refusal(wrapped(greedy), PASSWORD), /so much work/);
    const { pubkey } = generateKey();
    for (const none of ["not-a-key", pubkey, wrapped(bytesOf(secret).subarray(0, 157)), wrapped(Buffer.concat([bytesOf(secret), Buffer.alloc(1)])), Buffer.from(secret, "base64").toString().replace("untrusted", "trusted"), `${textOf(bytesOf(secret))}more\n`]) {
      assert.match(refusal(none), /is no secret key/);
    }
  });
});

describe("a signature", () => {
  it("has the four lines of minisign, and says what it is for", () => {
    const { secret, pubkey } = generateKey();
    const key = readKey(secret);
    const archive = randomBytes(100);
    const signature = signArchive({ archive, name: "alm 1.app.tar.gz", version: "1.2.3", key, now: 1_798_178_400_999 });
    const lines = Buffer.from(signature, "base64").toString().split("\n");
    assert.deepEqual([lines.length, lines[0], lines[2], lines[4]], [5, "untrusted comment: signature from tauri secret key", "trusted comment: timestamp:1798178400\tfile:alm 1.app.tar.gz\tversion:1.2.3", ""]);
    const own = Buffer.from(lines[1], "base64");
    assert.deepEqual([own.length, own.toString("latin1", 0, 2), own.subarray(2, 10)], [74, "ED", key.id]);
    assert.throws(() => checkUpdate({ archive, signature, version: "1.2.4", pubkey }), /does not name version 1\.2\.4/);
    assert.throws(() => checkUpdate({ archive, signature, version: "1.2.3", pubkey: generateKey().pubkey }), /another key/);
  });

  it("lets nobody write more into its comment", () => {
    const key = readKey(generateKey().secret);
    const sign = (name, version) => signArchive({ archive: Buffer.alloc(1), name, version, key });
    for (const version of ["1.2", "v1.2.3", "1.2.3\n", "1.2.3\tversion:9.9.9", " 1.2.3", "1.2.3-rc.1", "01.2.3", "", undefined]) assert.throws(() => sign("a.deb", version), /is not a version/, JSON.stringify(version));
    for (const name of ["a\tversion:9.9.9", "a\nb", "a\rb", "a b", "../a", "a/b", "a\\b", "", "..", "."]) assert.throws(() => sign(name, "1.2.3"), /is no name of a file/, JSON.stringify(name));
  });
});

const script = fileURLToPath(new URL("sign-update.mjs", import.meta.url));

// Everything above makes its keys itself, by the same idea of them. These come from Tauri.
describe("a key from Tauri's own CLI", () => {
  /** One archive that this signed with such a key. Its private half is gone, because a secret scanner would find it here. */
  it("made a signature that the updater takes, which is a test in Rust too", () => {
    const { version, name, archive: hex, signature, pubkey, otherPubkey } = JSON.parse(readFileSync(new URL("../apps/desktop/src-tauri/src/updates/tests/signed-update.json", import.meta.url), "utf8"));
    const archive = Buffer.from(hex, "hex");
    const signed = { archive, signature, version, pubkey };
    checkUpdate(signed);
    assert.match(Buffer.from(signature, "base64").toString().split("\n")[2], new RegExp(`^trusted comment: timestamp:\\d+\tfile:${RegExp.escape(name)}\tversion:${RegExp.escape(version)}$`));
    assert.throws(() => checkUpdate({ ...signed, version: "0.3.1" }), /does not name version/);
    assert.throws(() => checkUpdate({ ...signed, archive: archive.subarray(1) }), /does not match the archive/);
    assert.throws(() => checkUpdate({ ...signed, pubkey: otherPubkey }), /another key/);
  });

  const tauri = fileURLToPath(new URL("../apps/desktop/node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
  it("signs here as it does there", { skip: !existsSync(tauri) && "npm --prefix apps/desktop ci brings the CLI" }, (t) => {
    const folder = mkdtempSync(join(tmpdir(), "alm-tauri-test-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const run = (args, more) => {
      const env = Object.fromEntries(Object.entries({ ...process.env, ...more }).filter(([key]) => more?.[key] !== undefined || !key.startsWith("TAURI_")));
      const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: folder, env, encoding: "utf8" });
      return { status, said: stdout + stderr };
    };
    const file = join(folder, "alm_1.2.3_macos_aarch64.app.tar.gz");
    const archive = randomBytes(3000);
    writeFileSync(file, archive);
    for (const [index, password] of ["throwaway-test-password", ""].entries()) {
      const pair = join(folder, `pair-${index}`);
      const made = run([tauri, "signer", "generate", "--ci", "--password", password, "--write-keys", pair]);
      assert.equal(made.status, 0, made.said);
      const [secret, pubkey] = [pair, `${pair}.pub`].map((path) => readFileSync(path, "utf8"));
      assert.equal(publicKeyOf(readKey(secret, password)), pubkey);
      assert.match(refusal(secret, "wrong-password"), /PASSWORD is not the password/);

      const env = { TAURI_SIGNING_PRIVATE_KEY: secret, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
      const commentOf = (args) => {
        const { status, said } = run([...args], env);
        assert.equal(status, 0, said);
        const signature = readFileSync(`${file}.sig`, "utf8");
        rmSync(`${file}.sig`);
        checkUpdate({ archive, signature, version: "1.2.3", pubkey });
        return Buffer.from(signature, "base64").toString().split("\n")[2].replace(/timestamp:\d+/, "timestamp:0");
      };
      assert.equal(commentOf([script, file, "1.2.3"]), commentOf([tauri, "signer", "sign", "--app-version", "1.2.3", file]));
    }
  });
});

describe("the command", () => {

  it("makes a pair to throw away, and signs a file with it", (t) => {
    const folder = mkdtempSync(join(tmpdir(), "alm-sign-test-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const run = (args, env = {}) => {
      const { TAURI_SIGNING_PRIVATE_KEY: _, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: __, ...rest } = process.env;
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { env: { ...rest, ...env }, encoding: "utf8" });
      return { status, said: stdout + stderr };
    };
    const [pair, file] = [join(folder, "throwaway"), join(folder, `alm_${VERSION}_linux_x86_64.deb`)];
    assert.deepEqual(run(["--generate", pair]), { status: 0, said: "" });
    if (process.platform !== "win32") assert.equal(statSync(pair).mode & 0o777, 0o600);
    const [secret, pubkey] = [pair, `${pair}.pub`].map((path) => readFileSync(path, "utf8"));
    // The workflow hands each on as one line.
    for (const text of [secret, pubkey]) assert.match(text, /^[A-Za-z\d+/]+=*$/);
    assert.match(Buffer.from(pubkey, "base64").toString(), /^untrusted comment: minisign public key: [0-9A-F]{16}\nRW[A-Za-z\d+/]{54}\n$/);
    assert.equal(run(["--generate", pair]).status, 1, "Never over a key that is there.");
    assert.equal(readFileSync(pair, "utf8"), secret);

    const archive = randomBytes(2000);
    writeFileSync(file, archive);
    const check = (path) => checkUpdate({ archive, signature: readFileSync(path, "utf8"), version: VERSION, pubkey });
    assert.deepEqual(run([file, VERSION], { TAURI_SIGNING_PRIVATE_KEY: secret, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }), { status: 0, said: `Signed alm_${VERSION}_linux_x86_64.deb as version ${VERSION}.\n` });
    check(`${file}.sig`);
    assert.equal(run([file, VERSION, "--out", join(folder, "other")], { TAURI_SIGNING_PRIVATE_KEY: secret }).status, 0);
    check(join(folder, "other"));

    const wrong = run([file, VERSION], { TAURI_SIGNING_PRIVATE_KEY: wrapped(locked(secret, PASSWORD)), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "wrong-password" });
    assert.deepEqual(wrong, { status: 1, said: "TAURI_SIGNING_PRIVATE_KEY_PASSWORD is not the password of the updater's private key, or the key is damaged.\n" });
    assert.deepEqual(run([file, VERSION]), { status: 1, said: "TAURI_SIGNING_PRIVATE_KEY has no key to sign with.\n" });
    for (const args of [[], [file], [file, VERSION, "more"], ["--generate", pair, file], ["--generate", ""]]) assert.match(run(args, { TAURI_SIGNING_PRIVATE_KEY: secret }).said, /^Usage/, args.join(" "));
  });
});
