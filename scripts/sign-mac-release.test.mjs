import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkFeed } from "../apps/desktop/scripts/check-update.mjs";
import { askGitHub, checkNewest, checkNewestNightly, checkProvenance, checkSums, chooseIdentity, filesOf, isMachO, LAST_GATE, nightlyCommit, onlyDraft, parseTag, readAnswer, signingOrder, signRelease, withMacSignature, withoutMacWarning, writeSums } from "./sign-mac-release.mjs";
import { generateKey, readKey, signArchive } from "./sign-update.mjs";

const [COMMIT, OTHER_COMMIT] = ["a".repeat(40), "b".repeat(40)];
const NIGHTLY = "1.2.4-nightly.20261225.42";
const APP = "Artificial Light and Meatballs.app";
const [OURS, OTHER, HASHES] = ["Developer ID Application: Spaghettisoft, LLC (TEAM000001)", "Developer ID Application: Somebody Else (TEAM000002)", ["A", "B", "C"].map((letter) => letter.repeat(40))];
const listed = (...names) => `${names.map((name, index) => `  ${index + 1}) ${HASHES[index]} "${name}"\n`).join("")}     ${names.length} valid identities found\n`;
const MACHO = Buffer.from("cffaedfe0c000001", "hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const MAC = "**macOS will refuse the app at first,** because Apple hasn't checked this version. Open it once, then go to *System Settings → Privacy & Security* and choose *Open Anyway*.";
const WINDOWS = "**Windows will warn you,** because this version isn't signed with a certificate yet. Choose *More info* and then *Run anyway*.";
const notesOf = (...warnings) => `${[`Built from [\`${COMMIT.slice(0, 7)}\`](https://github.com/o/r/commit/${COMMIT}). ALM is young.`, "| System | File |\n| --- | --- |\n| Mac | `alm.dmg` |", ...warnings, "`SHA256SUMS` has the checksum of every file."].join("\n\n")}\n`;

/** What `gh api --include` prints. */
const answerOf = (status, body) => `HTTP/2.0 ${status} Whatever\nContent-Type: application/json; charset=utf-8\r\nX-Github-Request-Id: 1:2\r\n\r\n${typeof body === "string" ? body : JSON.stringify(body)}`;
/** As `gh` fails: what GitHub said comes on its output. The text always claims a 404, whatever the status is. */
const refusedBy = (status, body = { message: "Not Found", status: "404" }) => {
  throw Object.assign(new Error(`Command failed: gh api, HTTP ${status}`), { status: 1, stdout: answerOf(status, body), stderr: 'gh: {"status":"404"}' });
};

const folderOf = (t) => {
  const folder = mkdtempSync(join(tmpdir(), "alm-release-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

describe("the parts of a signed release", () => {
  it("come from a tag of any channel", () => {
    assert.deepEqual(parseTag("v1.2.3"), { tag: "v1.2.3", version: "1.2.3", channel: "stable" });
    assert.deepEqual(parseTag("v1.2.3-beta.4"), { tag: "v1.2.3-beta.4", version: "1.2.3-beta.4", channel: "beta" });
    assert.deepEqual(parseTag(`v${NIGHTLY}`), { tag: `v${NIGHTLY}`, version: NIGHTLY, channel: "nightly" });
    for (const tag of ["1.2.3", "v1.2", "v1.2.3-rc.1", "v1.2.3-nightly.42", "v1.2.3-nightly.2026122.42", "v1.2.3-nightly.202612250.42", "v1.2.3-nightly.20261225", `v${NIGHTLY}.1`, `v${NIGHTLY}\n`, "v1.2.3\n", "v1.2.3 --draft=false", "", null, undefined]) assert.throws(() => parseTag(tag), /is no tag/, JSON.stringify(tag));
  });

  it("are signed with the company's certificate, and never with a guess", () => {
    const ours = { hash: HASHES[0], name: OURS };
    assert.deepEqual(chooseIdentity(listed(OURS)), ours);
    assert.deepEqual(chooseIdentity(listed(OURS, OTHER, "Apple Development: Somebody (TEAM000003)")), ours);
    for (const identity of [OURS, HASHES[0], HASHES[0].toLowerCase()]) assert.deepEqual(chooseIdentity(listed(OURS, OURS.replace("1)", "9)")), { identity }), ours);
    // Apple writes the company's name with a capital S in the middle.
    const issued = OURS.replace("Spaghettisoft", "SpaghettiSoft");
    assert.deepEqual(chooseIdentity(listed(OTHER, issued)), { hash: HASHES[1], name: issued });
    assert.throws(() => chooseIdentity(listed(OTHER, issued), { identity: OTHER }), /not Spaghettisoft's/);
    // The same one in two keychains.
    assert.deepEqual(chooseIdentity(`${listed(OURS)}${listed(OURS)}`), ours);

    for (const none of [listed(), listed("Apple Development: Spaghettisoft (TEAM000001)")]) assert.throws(() => chooseIdentity(none), /no valid "Developer ID Application"/);
    assert.throws(() => chooseIdentity(listed(OURS), { identity: "Spaghettisoft" }), /no valid .* for --identity/);
    assert.throws(() => chooseIdentity(listed(OURS, OURS)), /more than one certificate/);
    assert.throws(() => chooseIdentity(listed(OURS, OURS), { identity: OURS }), /more than one certificate/);
    for (const identity of [undefined, OTHER, HASHES[0]]) assert.throws(() => chooseIdentity(listed(OTHER), { identity }), /not Spaghettisoft's/);
    assert.equal(chooseIdentity(listed(OTHER), { allowAny: true }).name, OTHER);
    assert.throws(() => chooseIdentity(listed(OURS, OTHER), { allowAny: true }), /more than one certificate/);
  });

  it("have notes that warn of Windows alone", () => {
    assert.equal(withoutMacWarning(notesOf(WINDOWS, MAC)), notesOf(WINDOWS));
    assert.equal(withoutMacWarning(notesOf(MAC)), notesOf());
    assert.equal(withoutMacWarning(notesOf(WINDOWS)), notesOf(WINDOWS));
    // Somebody edited them on GitHub.
    assert.equal(withoutMacWarning(notesOf(WINDOWS, MAC).replaceAll("\n", "\r\n")), notesOf(WINDOWS));
    // The workflow writes these very words.
    const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    for (const warning of [WINDOWS, MAC]) assert.ok(workflow.includes(`echo "${warning}"`), warning);
  });

  it("are all listed in SHA256SUMS, as sha256sum does it", (t) => {
    const folder = folderOf(t);
    const files = filesOf("1.2.3");
    assert.equal(files.length, 8);
    const nightly = filesOf(NIGHTLY);
    assert.equal(nightly.length, 7);
    assert.deepEqual(nightly, files.filter((name) => !name.includes("_aur")).map((name) => name.replace("1.2.3", NIGHTLY)));
    for (const name of files) writeFileSync(join(folder, name), name);
    writeSums(folder, "1.2.3");
    const text = readFileSync(join(folder, "SHA256SUMS"), "utf8");
    assert.equal(text, files.filter((name) => name !== "SHA256SUMS").map((name) => `${sha256(name)}  ${name}\n`).join(""));
    if (process.platform === "linux") execFileSync("sha256sum", ["--check", "--strict", "--quiet", "SHA256SUMS"], { cwd: folder });

    const refused = (sums, why) => {
      writeFileSync(join(folder, "SHA256SUMS"), sums);
      assert.throws(() => checkSums(folder, "1.2.3"), why);
    };
    const lines = text.trimEnd().split("\n");
    refused(`${lines.slice(1).join("\n")}\n`, /does not list every file once/);
    refused(`${[...lines, lines[0]].join("\n")}\n`, /does not list every file once/);
    refused(`${text}${"0".repeat(64)}  ../x\n`, /does not list every file once/);
    refused(text.trimEnd(), /is cut off/);
    refused(text.replace(/^./, (digit) => (digit === "0" ? "1" : "0")), /_aur\.tar\.gz is not the file/);
    writeFileSync(join(folder, "SHA256SUMS"), text);
    checkSums(folder, "1.2.3");
    assert.throws(() => checkSums(folder, "1.2.4"), /has not the 8 files/);
    writeFileSync(join(folder, "more"), "");
    assert.throws(() => checkSums(folder, "1.2.3"), /has not the 8 files/);
  });

  it("are 7 for a nightly build, and a package for Arch is one too many", (t) => {
    const folder = folderOf(t);
    for (const name of filesOf(NIGHTLY)) writeFileSync(join(folder, name), name);
    writeSums(folder, NIGHTLY);
    assert.equal(readFileSync(join(folder, "SHA256SUMS"), "utf8").split("\n").length, 7, "Six lines, and the end of the last one.");
    const aur = join(folder, `alm_${NIGHTLY}_aur.tar.gz`);
    writeFileSync(aur, "");
    assert.throws(() => checkSums(folder, NIGHTLY), /has not the 7 files/);
    rmSync(aur);
    rmSync(join(folder, "latest.json"));
    assert.throws(() => checkSums(folder, NIGHTLY), /has not the 7 files/);
  });

  it("say which commit was built, and it is the one of the tag", () => {
    const [other, link] = [OTHER_COMMIT, (sha) => `Built from [\`x\`](https://github.com/o/r/commit/${sha}).`];
    for (const good of [
      { targetCommitish: "main", body: notesOf(MAC) },
      { targetCommitish: COMMIT, body: "Somebody wrote other notes." },
      { targetCommitish: COMMIT, body: link(COMMIT.toUpperCase()) },
      { body: link(COMMIT) },
    ]) checkProvenance(good, COMMIT);
    for (const none of [{}, { targetCommitish: "main", body: "" }, { targetCommitish: "", body: null }, { targetCommitish: "main", body: `Built from ${COMMIT}.` }, { targetCommitish: COMMIT.slice(0, 7), body: link(COMMIT.slice(0, 39)) }, { targetCommitish: "main", body: link(`${COMMIT}a`) }]) {
      assert.throws(() => checkProvenance(none, COMMIT), /Neither the draft nor its notes say/, JSON.stringify(none));
    }
    // One that is right doesn't make up for one that is wrong.
    for (const wrong of [{ targetCommitish: other, body: "" }, { targetCommitish: "main", body: link(other) }, { targetCommitish: other, body: link(COMMIT) }, { targetCommitish: COMMIT, body: link(other) }, { targetCommitish: "main", body: `${link(COMMIT)} ${link(other)}` }]) {
      assert.throws(() => checkProvenance(wrong, COMMIT), /another commit than the one that was built/, JSON.stringify(wrong));
    }
  });

  it("say it twice for a nightly build, which has no tag yet", () => {
    const link = (sha) => `Built from [\`x\`](https://github.com/o/r/commit/${sha}).`;
    assert.equal(nightlyCommit({ targetCommitish: COMMIT, body: notesOf(MAC) }), COMMIT);
    assert.equal(nightlyCommit({ targetCommitish: COMMIT.toUpperCase(), body: `${link(COMMIT)} ${link(COMMIT.toUpperCase())}` }), COMMIT);
    for (const half of [{}, { targetCommitish: COMMIT, body: "Somebody wrote other notes." }, { targetCommitish: COMMIT, body: null }, { targetCommitish: "main", body: link(COMMIT) }, { targetCommitish: COMMIT.slice(0, 39), body: link(COMMIT) }, { targetCommitish: COMMIT, body: link(COMMIT.slice(0, 7)) }]) {
      assert.throws(() => nightlyCommit(half), /both have to say which commit/, JSON.stringify(half));
    }
    for (const body of [link(OTHER_COMMIT), `${link(COMMIT)} ${link(OTHER_COMMIT)}`]) assert.throws(() => nightlyCommit({ targetCommitish: COMMIT, body }), /another commit than the one that its notes link to/);
  });

  it("never take Nightly back, neither to an older version nor to an older commit", () => {
    const check = (there, status) => checkNewestNightly({ version: NIGHTLY, commit: COMMIT }, there, () => status ?? assert.fail("It asked."));
    check(null);
    const older = "1.2.4-nightly.20261224.41";
    for (const status of ["ahead", "identical"]) check({ version: older, commit: OTHER_COMMIT }, status);
    // The same commit, built once more.
    check({ version: older, commit: COMMIT });
    check({ version: "1.2.3", commit: OTHER_COMMIT }, "ahead");
    for (const version of [NIGHTLY, "1.2.4-nightly.20261225.43", "1.2.4-nightly.20261226.1", "1.2.4", "1.3.0-beta.1"]) assert.throws(() => check({ version, commit: COMMIT }), new RegExp(`Nightly has ${RegExp.escape(version)} already, and never goes back`), version);
    assert.throws(() => check({ version: older, commit: OTHER_COMMIT }, "behind"), /has a newer commit already: b{40}/);
    assert.throws(() => check({ version: older, commit: OTHER_COMMIT }, "diverged"), /has a commit that this one doesn't come after: b{40}/);
    for (const status of ["", "null"]) assert.throws(() => check({ version: older, commit: OTHER_COMMIT }, status), /can't compare/);
    assert.throws(() => check({ version: undefined, commit: COMMIT }), /is not a version/);
  });

  it("wait for the same answer of CI as the release workflow", () => {
    assert.ok(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8").includes(`--jq '${LAST_GATE}'`));
  });

  it("never take Stable back, and a beta has nothing to do with it", () => {
    const check = (tag, latest) => checkNewest(parseTag(tag), latest);
    check("v0.1.0", null);
    for (const [tag, latest] of [["v0.2.0", "0.1.0"], ["v0.10.0", "0.9.9"], ["v1.0.0", "0.99.99"], ["v0.2.0", "0.2.0-beta.3"]]) check(tag, latest);
    for (const [tag, latest] of [["v0.1.0", "0.2.0"], ["v0.2.0", "0.2.0"], ["v0.9.9", "0.10.0"], ["v0.99.99", "1.0.0"]]) assert.throws(() => check(tag, latest), new RegExp(`Stable has ${RegExp.escape(latest)} already, and never goes back`), `${tag} after ${latest}`);
    for (const latest of [null, "0.1.0", "0.2.0", "9.0.0"]) for (const tag of ["v0.2.0-beta.1", "v0.2.0-nightly.20261225.42"]) check(tag, latest);
    // What nobody can compare is no reason to go on.
    for (const latest of ["latest", "", undefined]) assert.throws(() => check("v0.2.0", latest), /is not a version/);
  });

  /** An app with these files. Whatever ends with a slash is an empty folder. */
  const appOf = (t, paths) => {
    const app = join(folderOf(t), "Some.app");
    for (const [path, bytes] of Object.entries(paths)) {
      const place = join(app, "Contents", path);
      mkdirSync(path.endsWith("/") ? place : dirname(place), { recursive: true });
      if (!path.endsWith("/")) writeFileSync(place, bytes);
    }
    return { app, at: (path) => join(app, "Contents", path), order: () => signingOrder(app).map((path) => path.slice(app.length + 1).replaceAll("\\", "/").replace(/^Contents\//, "")) };
  };

  it("have programs that are found by what they are, the inner ones first", (t) => {
    const { order } = appOf(t, { "MacOS/alm": MACHO, "Resources/runtime/node": MACHO, "Resources/runtime/LICENSE": "text", "Resources/worker/a/b/index.node": MACHO, "Resources/worker/a/lib.dylib": Buffer.from("cafebabe00000002", "hex"), "Resources/worker/Main.class": Buffer.from("cafebabe00000041", "hex"), "Resources/empty": "" });
    assert.deepEqual(order(), ["Resources/worker/a/b/index.node", "Resources/worker/a/lib.dylib", "Resources/runtime/node", "MacOS/alm", ""]);
    assert.equal(isMachO(MACHO.subarray(0, 4)), false);
    assert.throws(appOf(t, { "MacOS/alm": "a script", "MacOS/other": MACHO }).order, /has no program at/);
  });

  it("have programs and bundles in any folder, and each is signed after what is inside of it", (t) => {
    const { order } = appOf(t, {
      "MacOS/alm": MACHO,
      "MacOS/beside": MACHO,
      "Info.plist": "<plist/>",
      "Frameworks/libz.dylib": MACHO,
      "Frameworks/F.framework/Versions/A/F": MACHO,
      "Frameworks/F.framework/Versions/A/XPCServices/S.xpc/Contents/MacOS/S": MACHO,
      "Helpers/H.app/Contents/MacOS/H": MACHO,
      "Helpers/H.app/Contents/PlugIns/p.dylib": MACHO,
      "PlugIns/E.appex/Contents/MacOS/E": MACHO,
      "PlugIns/P.plugin/": "",
      "Library/LaunchServices/daemon": MACHO,
      "SharedSupport/deep/er/tool": MACHO,
      "Resources/B.bundle/Contents/Info.plist": "<plist/>",
    });
    assert.deepEqual(order(), [
      "Frameworks/F.framework/Versions/A/XPCServices/S.xpc/Contents/MacOS/S",
      "Frameworks/F.framework/Versions/A/F",
      "Helpers/H.app/Contents/PlugIns/p.dylib",
      // It seals its own bundle, so the library beside it comes first.
      "Helpers/H.app/Contents/MacOS/H",
      "PlugIns/E.appex/Contents/MacOS/E",
      "SharedSupport/deep/er/tool",
      "Library/LaunchServices/daemon",
      "Frameworks/libz.dylib",
      "MacOS/beside",
      "Frameworks/F.framework/Versions/A/XPCServices/S.xpc",
      "Frameworks/F.framework",
      "Helpers/H.app",
      "PlugIns/E.appex",
      "PlugIns/P.plugin",
      "Resources/B.bundle",
      "MacOS/alm",
      "",
    ]);
  });

  // Windows only lets an administrator make a link.
  it("have no link that leads out of the app, and none is followed", { skip: process.platform === "win32" }, (t) => {
    const paths = { "MacOS/alm": MACHO, "Frameworks/F.framework/Versions/A/F": MACHO };
    const { app, at, order } = appOf(t, paths);
    const before = order();
    symlinkSync("A", at("Frameworks/F.framework/Versions/Current"));
    symlinkSync("Versions/Current/F", at("Frameworks/F.framework/F"));
    symlinkSync("../../Frameworks", at("Frameworks/F.framework/round"));
    assert.deepEqual(order(), before, "Each is there once, and a circle comes to an end.");

    for (const [target, why] of [
      ["../../../evil", /leads out of it: Contents\/Resources\/link to \.\.\/\.\.\/\.\.\/evil/],
      // It begins with the same letters.
      ["../../../Some.app-2", /leads out of it/],
      ["../../..", /leads out of it/],
      ["../..", /leads out of it/],
      ["/usr/bin/true", /leads out of it/],
      // Only where the app is now.
      [at("MacOS/alm"), /leads out of it/],
      ["nowhere", /leads nowhere/],
      ["link", /leads nowhere/],
    ]) {
      const one = appOf(t, paths);
      mkdirSync(one.at("Resources"));
      writeFileSync(join(dirname(one.app), "evil"), MACHO);
      mkdirSync(`${one.app}-2`);
      symlinkSync(target, one.at("Resources/link"));
      assert.throws(one.order, why, target);
    }
    // One that leads there by way of another.
    writeFileSync(join(dirname(app), "evil"), MACHO);
    symlinkSync("../../..", at("Frameworks/up"));
    symlinkSync("up/evil", at("Frameworks/far"));
    assert.throws(order, /leads out of it/);
    symlinkSync(app, `${app}-link`);
    assert.throws(() => signingOrder(`${app}-link`), /is no folder/);
  });
});

describe("an answer from GitHub", () => {
  const trap = '{"message":"x","status":"404"}';
  const ask = (run) => askGitHub("repos/o/r/releases/latest", (...asked) => {
    assert.deepEqual(asked, ["gh", ["api", "--include", "repos/o/r/releases/latest"]]);
    return run();
  });

  it("is null only for a real 404", () => {
    for (const start of ["HTTP/2.0 404 Not Found", "HTTP/1.1 404 Not Found", "HTTP/2 404"]) assert.equal(readAnswer(`${start}\r\nX: y\r\n\r\n${trap}`), null, start);
    assert.equal(ask(() => refusedBy(404)), null);
    assert.equal(ask(() => refusedBy(404, "")), null);
  });

  it("is the JSON of a good one, whatever is in it", () => {
    assert.deepEqual(readAnswer(answerOf(200, { tag_name: "v1.2.3" })), { tag_name: "v1.2.3" });
    assert.deepEqual(ask(() => answerOf(200, trap)), JSON.parse(trap));
    assert.throws(() => readAnswer(answerOf(200, "<html>")), SyntaxError);
    assert.throws(() => readAnswer(answerOf(200, "")), SyntaxError);
  });

  it("is never null for a good one, which would look like a 404", () => {
    for (const body of ["null", " null\n", "false", "0", '""', '"x"']) {
      assert.throws(() => readAnswer(answerOf(200, body)), /HTTP 200, but with no object or list/, body);
      assert.throws(() => ask(() => answerOf(200, body)), /HTTP 200, but with no object or list/, body);
    }
  });

  it("throws for any other status, even if its text or an error says 404", () => {
    for (const status of [301, 400, 401, 403, 422, 429, 500, 502, 503]) {
      for (const body of [trap, "HTTP/2.0 404 Not Found\r\n\r\n", `\nHTTP/2.0 404 Not Found\n\n${trap}`]) {
        if (status === 301 && body.startsWith("HTTP")) continue;
        assert.throws(() => readAnswer(answerOf(status, body)), new RegExp(`HTTP ${status}`), `${status} ${body}`);
        assert.throws(() => ask(() => refusedBy(status, body)), new RegExp(`releases/latest: .*HTTP ${status}`), `${status} ${body}`);
      }
    }
  });

  it("throws when there is none", () => {
    for (const nothing of ["", trap, "gh: Not Found (HTTP 404)", " HTTP/2.0 404 Not Found", "HTTP/2.0 4040", "error\nHTTP/2.0 404 Not Found\r\n\r\n"]) assert.throws(() => readAnswer(nothing), /no answer from GitHub/, nothing);
    const failed = (more) => () => {
      throw Object.assign(new Error("dial tcp: no such host"), more);
    };
    for (const more of [{}, { stdout: "" }, { stdout: null }, { stdout: trap }, { stdout: "", stderr: `gh: Not Found (HTTP 404) ${trap}` }]) assert.throws(() => ask(failed(more)), /no answer from GitHub\. dial tcp: no such host/);
    // It broke off after a good start.
    assert.throws(() => ask(failed({ stdout: answerOf(200, "{}") })), /^Error: dial tcp/);
  });

  it("is the last one, when others led to it", () => {
    const moved = `HTTP/1.1 301 Moved Permanently\r\nLocation: https://api.github.com/x\r\n\r\n`;
    assert.equal(readAnswer(`${moved}${answerOf(404, trap)}`), null);
    assert.deepEqual(readAnswer(`HTTP/1.1 100 Continue\r\n\r\n${moved}${answerOf(200, [1])}`), [1]);
    assert.throws(() => readAnswer(`${moved}${answerOf(500, trap)}`), /HTTP 500/);
  });
});

describe("the only draft", () => {
  const find = (...tags) => onlyDraft({
    repo: "o/r",
    run: (program, args) => {
      assert.deepEqual([program, ...args], ["gh", "api", "--paginate", "repos/o/r/releases?per_page=100", "--jq", ".[] | select(.draft == true) | .tag_name"]);
      return tags.map((tag) => `${tag}\n`).join("");
    },
  });

  it("is chosen when nobody could mean another one", () => {
    for (const tag of ["v1.2.3", "v1.2.3-beta.4", `v${NIGHTLY}`]) {
      assert.equal(find(tag), tag);
      assert.equal(find("untagged-1", tag, "v1.2.3-rc.1", ""), tag);
    }
  });

  it("is not there, or is one of several, which are all named", () => {
    for (const none of [[], [""], ["untagged-1", "website"]]) assert.throws(() => find(...none), /There is no draft/);
    assert.throws(() => find("v1.2.3", `v${NIGHTLY}`, "v1.2.3-beta.4"), { message: `There is more than one draft, so give the tag of the one you mean:\n  v1.2.3\n  v${NIGHTLY}\n  v1.2.3-beta.4` });
    // GitHub lets two drafts have the same tag.
    assert.throws(() => find("v1.2.3", "v1.2.3"), /more than one draft/);
  });
});

// The programs of a Mac and GitHub are played here. Signing, the checksums, the archives and the feed are real.
describe("signing a draft", { skip: process.platform === "win32" }, () => {
  /** What the release workflow leaves behind, and everybody that the script talks to. */
  function stage(t, { version = "1.2.3", more = {} } = {}) {
    const folder = folderOf(t);
    const github = join(folder, "github");
    mkdirSync(github);
    const { secret, pubkey } = generateKey();
    const key = readKey(secret);
    for (const path of ["MacOS/alm", "Resources/runtime/node", "Frameworks/F.framework/F"]) {
      mkdirSync(dirname(join(folder, APP, "Contents", path)), { recursive: true });
      writeFileSync(join(folder, APP, "Contents", path), MACHO);
    }
    const own = (ending) => join(github, `alm_${version}_${ending}`);
    execFileSync("tar", ["-czf", own("macos_aarch64.app.tar.gz"), "-C", folder, APP], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const isNightly = version.includes("-nightly.");
    for (const ending of [...(isNightly ? [] : ["aur.tar.gz"]), "linux_x86_64.AppImage", "linux_x86_64.deb", "macos_aarch64.dmg", "windows_x86_64-setup.exe"]) writeFileSync(own(ending), randomBytes(300));
    const platforms = Object.fromEntries(Object.entries({ "windows-x86_64": "windows_x86_64-setup.exe", "darwin-aarch64": "macos_aarch64.app.tar.gz", "linux-x86_64": "linux_x86_64.AppImage", "linux-x86_64-deb": "linux_x86_64.deb" }).map(([platform, ending]) => {
      const name = basename(own(ending));
      return [platform, { url: `https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases/download/v${version}/${name}`, signature: signArchive({ archive: readFileSync(own(ending)), name, version, key }) }];
    }));
    writeFileSync(join(github, "latest.json"), `${JSON.stringify({ version, pub_date: "2026-12-25T06:00:00Z", platforms }, null, 2)}\n`);
    writeSums(github, version);

    const release = { isDraft: true, isPrerelease: version.includes("-"), body: notesOf(WINDOWS, MAC), targetCommitish: isNightly ? COMMIT : "main", url: "https://github.com/o/r/releases/tag/untagged-1" };
    const [ran, said, told] = [[], [], []];
    const world = { release, commit: COMMIT, onMain: "ahead", latest: () => "v1.2.2", tags: [], gate: "success", feeds: { version: "1.2.4-nightly.20261224.41", commit: "f".repeat(40) }, feedsAnswer: undefined, sinceFeeds: "ahead", drafts: [`v${version}`], taggedAs: undefined, identities: listed(OURS), chips: "arm64", verdict: "Accepted", entitlements: () => "<plist/>", onNotarize: () => {}, onUpload: () => {}, onDownload: () => {}, work: undefined, ...more };
    const FEEDS = "e".repeat(40);
    /** GitHub's own answers. The ones with `--include` come with their status, and the others as their filter leaves them. */
    const api = (args) => {
      const path = args.find((arg) => arg.startsWith("repos/o/r/")).slice("repos/o/r/".length);
      const { feeds } = world;
      const file = (text) => answerOf(200, { encoding: "base64", content: `${Buffer.from(text).toString("base64")}\n` });
      const included = {
        "releases/latest": () => world.latestAnswer?.() ?? answerOf(200, { tag_name: world.latest() }),
        "branches/feeds": () => world.feedsAnswer?.() ?? (feeds ? answerOf(200, { commit: { sha: FEEDS } }) : refusedBy(404)),
        [`contents/nightly.json?ref=${FEEDS}`]: () => (feeds.version ? file(JSON.stringify({ version: feeds.version })) : refusedBy(404)),
        [`contents/nightly-commit.txt?ref=${FEEDS}`]: () => (feeds.commit ? file(`${feeds.commit}\n`) : refusedBy(404)),
      };
      if (included[path]) {
        assert.equal(args[0], "--include", path);
        return included[path]();
      }
      assert.ok(!args.includes("--include"), path);
      if (path === "releases?per_page=100") return world.drafts.map((tag) => `${tag}\n`).join("");
      if (path === `commits/v${version}`) {
        // A nightly build has no tag before it is out.
        assert.ok(!isNightly || !release.isDraft, "There is no such tag yet.");
        return `${(!release.isDraft && world.taggedAs) || world.commit}\n`;
      }
      if (path === `git/matching-refs/tags/v${version}`) return JSON.stringify(world.tags);
      if (path === `compare/${world.commit}...main`) return `${world.onMain}\n`;
      if (path === `compare/${feeds?.commit}...${world.commit}`) return `${world.sinceFeeds}\n`;
      if (path === `commits/${world.commit}/check-runs?check_name=ci-merge-gate&per_page=100`) return `${world.gate}\n`;
      return assert.fail(`Nobody should ask for ${path}`);
    };
    const programs = {
      security: () => world.identities,
      lipo: () => `${world.chips}\n`,
      tar: (args, env) => execFileSync("tar", args, { env: { ...process.env, ...env } }),
      ditto: (args) => (args[0] === "-c" ? writeFileSync(args.at(-1), "zip") : cpSync(...args, { recursive: true })),
      hdiutil: (args) => {
        const from = args[args.indexOf("-srcfolder") + 1];
        assert.deepEqual(readdirSync(from).sort(), ["Applications", APP]);
        assert.ok(lstatSync(join(from, "Applications")).isSymbolicLink());
        writeFileSync(args.at(-1), "signed dmg");
      },
      codesign: (args) => {
        if (args.includes("--display")) return world.entitlements();
        // A signature is something at the end, so the archive changes with it.
        if (args.includes("--force") && !statSync(args.at(-1)).isDirectory()) writeFileSync(args.at(-1), Buffer.concat([readFileSync(args.at(-1)), Buffer.from("signed")]));
      },
      spctl: () => "",
      xcrun: ([tool, verb]) => {
        if (tool !== "notarytool") return assert.match(verb, /^(?:staple|validate)$/);
        world.onNotarize();
        return JSON.stringify({ id: "some-id", status: world.verdict });
      },
      gh: (args) => {
        const [kind, verb] = args;
        if (kind === "api") return api(args.slice(1));
        assert.deepEqual([kind, args[2], args[3], args[4]], ["release", `v${version}`, "--repo", "o/r"]);
        if (verb === "view") return JSON.stringify(release);
        if (verb === "download") {
          if (basename(args.at(-1)) === "assets") world.work = dirname(args.at(-1));
          assert.equal(statSync(world.work).mode & 0o777, 0o700);
          cpSync(github, args.at(-1), { recursive: true });
          return world.onDownload(basename(args.at(-1)));
        }
        assert.ok(release.isDraft, "Nothing changes once it is out.");
        if (verb === "upload") {
          for (const path of args.slice(6)) copyFileSync(path, join(github, basename(path)));
          return world.onUpload();
        }
        assert.equal(verb, "edit");
        if (args.includes("--notes-file")) release.body = readFileSync(args.at(-1), "utf8");
        if (args.includes("--draft=false")) release.isDraft = false;
      },
    };
    const run = (program, args, env) => {
      ran.push([program, ...args].join(" "));
      return programs[program](args, env) ?? "";
    };
    const tell = (feed, commit, repo) => {
      assert.equal(release.isDraft, false, "The release is out before anybody hears of it.");
      if (world.tellFails) throw new Error("no network");
      told.push({ feed: readFileSync(feed, "utf8"), commit, repo });
      return "The nightly feed has it now.";
    };
    const before = Object.fromEntries(readdirSync(github).map((name) => [name, readFileSync(join(github, name), "utf8")]));
    return {
      world, release, ran, said, told, github, pubkey, secret, own,
      sign: (options) => signRelease({ tag: `v${version}`, key, repo: "o/r", run, tell, say: (line) => said.push(line), ...options }),
      changed: () => readdirSync(github).filter((name) => readFileSync(join(github, name), "utf8") !== before[name]),
      check: () => {
        checkSums(github, version);
        checkFeed({ feed: JSON.parse(readFileSync(join(github, "latest.json"), "utf8")), version, pubkey, read: (name) => readFileSync(join(github, name)) });
      },
    };
  }
  const writes = (ran) => ran.filter((line) => /^gh release (?!view|download)/.test(line));

  it("changes what is the Mac's, and leaves a draft that can be looked at", (t) => {
    const { world, release, ran, said, told, github, secret, sign, changed, check } = stage(t);
    const feed = () => JSON.parse(readFileSync(join(github, "latest.json"), "utf8"));
    const old = feed();
    sign();
    check();
    assert.deepEqual(changed(), ["SHA256SUMS", "alm_1.2.3_macos_aarch64.app.tar.gz", "alm_1.2.3_macos_aarch64.dmg", "latest.json"]);
    assert.deepEqual(feed(), withMacSignature(old, feed().platforms["darwin-aarch64"].signature));
    assert.notDeepEqual(feed(), old);
    assert.equal(release.body, notesOf(WINDOWS));
    assert.equal(release.isDraft, true);
    assert.deepEqual(told, []);
    assert.match(said.at(-1), /still a draft: https:\S+\n[^]*run this again with --publish/);
    // Only this script looks whether Stable has something newer by then.
    assert.doesNotMatch(said.join("\n"), /--draft=false/);

    const app = join(world.work, "app", APP);
    const flags = `codesign --force --timestamp --options runtime --preserve-metadata=entitlements --sign ${HASHES[0]}`;
    const dmg = join(world.work, "assets/alm_1.2.3_macos_aarch64.dmg");
    const submit = (file) => `xcrun notarytool submit ${file} --keychain-profile alm-notary --wait --output-format json`;
    const steps = [
      `${flags} ${app}/Contents/Frameworks/F.framework/F`, `${flags} ${app}/Contents/Resources/runtime/node`, `${flags} ${app}/Contents/Frameworks/F.framework`, `${flags} ${app}/Contents/MacOS/alm`, `${flags} ${app}`,
      `codesign --verify --deep --strict --verbose=2 ${app}`,
      submit(join(world.work, "app.zip")), `xcrun stapler staple ${app}`, `xcrun stapler validate ${app}`, `spctl --assess --type execute --verbose=4 ${app}`,
      `tar -czf ${dmg.replace("dmg", "app.tar.gz")} -C ${join(world.work, "app")} ${APP}`,
      `codesign --force --timestamp --sign ${HASHES[0]} ${dmg}`, submit(dmg), `xcrun stapler staple ${dmg}`, `xcrun stapler validate ${dmg}`,
    ];
    assert.deepEqual(ran.filter((line) => steps.includes(line)), steps);
    assert.ok(![...ran, ...said].some((line) => line.includes(secret)));
    assert.equal(existsSync(world.work), false);
  });

  for (const [version, kind] of [["1.2.3", "--latest"], ["1.2.3-beta.4", "--prerelease"], [NIGHTLY, "--prerelease"]]) it(`publishes ${version} with ${kind} once all of it is there`, (t) => {
    const { release, ran, told, github, sign, check } = stage(t, { version });
    sign({ isPublishing: true });
    check();
    assert.equal(release.isDraft, false);
    assert.equal(writes(ran).at(-1), `gh release edit v${version} --repo o/r --draft=false ${kind}`);
    assert.deepEqual(told, [{ feed: readFileSync(join(github, "latest.json"), "utf8"), commit: COMMIT, repo: "o/r" }]);
    assert.equal(release.body, notesOf(WINDOWS));
    assert.equal(ran.at(-1), `gh api repos/o/r/commits/v${version} --jq .sha`, "It looks at the tag that GitHub made.");
  });

  it("takes the only draft when nobody names one, and none of several", (t) => {
    const only = stage(t, { version: NIGHTLY });
    only.sign({ tag: undefined, isLatestDraft: true, isPublishing: true });
    assert.equal(only.release.isDraft, false);
    for (const [drafts, why] of [[[], /There is no draft/], [["v1.2.3", `v${NIGHTLY}`], /more than one draft[^]*v1\.2\.3\n {2}v1\.2\.4-nightly/]]) {
      const { ran, sign } = stage(t, { version: NIGHTLY, more: { drafts } });
      assert.throws(() => sign({ tag: undefined, isLatestDraft: true, isPublishing: true }), why);
      assert.equal(ran.filter((line) => line.startsWith("gh")).length, 1);
    }
  });

  it("publishes the first nightly build of all, and the same commit again", (t) => {
    for (const more of [{ feeds: null }, { feeds: { version: "1.2.4-nightly.20261225.41", commit: COMMIT }, sinceFeeds: "identical" }, { tags: [{ ref: `refs/tags/v${NIGHTLY}`, object: { sha: COMMIT } }, { ref: `refs/tags/v${NIGHTLY}0`, object: { sha: OTHER_COMMIT } }] }]) {
      const { release, sign, check } = stage(t, { version: NIGHTLY, more });
      sign({ isPublishing: true });
      check();
      assert.equal(release.isDraft, false);
    }
  });

  it("refuses a nightly draft that nobody should get, at the start and right before it is out", (t) => {
    const changes = [
      ["both have to say which commit", ({ release }) => (release.targetCommitish = "main")],
      ["both have to say which commit", ({ release }) => (release.body = "Somebody wrote other notes.")],
      ["another commit than the one that its notes link to", ({ release }) => (release.targetCommitish = OTHER_COMMIT)],
      ["is no prerelease, and that is wrong for nightly", ({ release }) => (release.isPrerelease = false)],
      ["is another commit already", ({ world }) => (world.tags = [{ ref: `refs/tags/v${NIGHTLY}`, object: { sha: OTHER_COMMIT } }])],
      ["not on main", ({ world }) => (world.onMain = "diverged")],
      ...["", "null", "failure", "cancelled"].map((gate) => ["ci-merge-gate has not passed", ({ world }) => (world.gate = gate)]),
      ["Nightly has 1\\.2\\.4 already", ({ world }) => (world.feeds = { version: "1.2.4", commit: COMMIT })],
      ["Nightly has a newer commit already", ({ world }) => (world.sinceFeeds = "behind")],
      ["has a commit that this one doesn't come after", ({ world }) => (world.sinceFeeds = "diverged")],
      ["HTTP 200, but with no object or list", ({ world }) => (world.feedsAnswer = () => answerOf(200, "null"))],
      // Its text says 404, and it is none. So there may well be a feed.
      ...[403, 500, 502].map((status) => [`HTTP ${status}`, ({ world }) => (world.feedsAnswer = () => refusedBy(status))]),
      ["feeds has no nightly\\.json", ({ world }) => (world.feeds = { commit: OTHER_COMMIT })],
      ["feeds has no nightly-commit\\.txt", ({ world }) => (world.feeds = { version: "1.2.3" })],
      ["doesn't say which commit", ({ world }) => (world.feeds = { version: "1.2.3", commit: "main" })],
      ["is out already", ({ release }) => (release.isDraft = false)],
    ];
    for (const [words, change] of changes) {
      const why = new RegExp(words);
      const first = stage(t, { version: NIGHTLY });
      change(first);
      assert.throws(() => first.sign({ isPublishing: true }), why);
      assert.deepEqual([writes(first.ran), first.told, first.world.work], [[], [], undefined], String(why));
      const last = stage(t, { version: NIGHTLY });
      last.world.onDownload = (folder) => folder === "again" && change(last);
      assert.throws(() => last.sign({ isPublishing: true }), why);
      assert.ok(!last.ran.some((line) => line.includes("--draft=false")), String(why));
      assert.deepEqual(last.told, []);
    }
  });

  it("tells nobody when the tag is another commit in the end", (t) => {
    for (const version of ["1.2.3", NIGHTLY]) {
      const { release, told, sign } = stage(t, { version, more: { taggedAs: OTHER_COMMIT } });
      assert.throws(() => sign({ isPublishing: true }), /is out, but its tag is b{40}, and not a{40}/);
      assert.deepEqual([release.isDraft, told], [false, []]);
    }
  });

  it("publishes the first stable release of all, and never asks about Stable for a beta", (t) => {
    const first = stage(t, { more: { latest: () => refusedBy(404) } });
    first.sign({ isPublishing: true });
    assert.equal(first.release.isDraft, false);
    const beta = stage(t, { version: "1.2.3-beta.4", more: { latest: () => assert.fail("It asked.") } });
    beta.sign({ isPublishing: true });
    assert.equal(beta.release.isDraft, false);
  });

  it("looks once more right before it publishes, and then nothing comes between", (t) => {
    const changes = [
      [/Stable has 1\.3\.0 already/, ({ world }) => (world.latest = () => "v1.3.0")],
      [/HTTP 500/, ({ world }) => (world.latest = () => refusedBy(500))],
      [/HTTP 200, but with no object or list/, ({ world }) => (world.latestAnswer = () => answerOf(200, "null"))],
      [/is a prerelease, and that is wrong for stable/, ({ release }) => (release.isPrerelease = true)],
      [/another commit than the one that was built/, ({ world }) => (world.commit = OTHER_COMMIT)],
      [/moved to another commit meanwhile/, ({ world, release }) => {
        world.commit = OTHER_COMMIT;
        release.body = release.body.replaceAll(COMMIT, world.commit);
      }],
      [/Neither the draft nor its notes say/, ({ release }) => (release.body = "")],
      [/is out already/, ({ release }) => (release.isDraft = false)],
    ];
    for (const [why, change] of changes) {
      const all = stage(t);
      // After the last download, when every file has been checked.
      all.world.onDownload = (folder) => folder === "again" && change(all);
      assert.throws(() => all.sign({ isPublishing: true }), why);
      assert.ok(!all.ran.some((line) => line.includes("--draft=false")), String(why));
      assert.deepEqual(all.told, []);
      // The same after Apple's answer, and then the draft stays as it was too.
      const early = stage(t);
      early.world.onNotarize = () => change(early);
      assert.throws(() => early.sign({ isPublishing: true }), why);
      assert.deepEqual(writes(early.ran), [], String(why));
    }
    const before = (version, count) => {
      const { ran, sign } = stage(t, { version });
      sign({ isPublishing: true });
      const at = ran.findIndex((line) => line.includes("--draft=false"));
      return ran.slice(at - count, at).map((line) => line.replace(" --include", "").split(/ (?=--)/)[0]);
    };
    const onMain = `gh api repos/o/r/compare/${COMMIT}...main`;
    const download = /^gh release download /;
    const [last, ...stable] = before("1.2.3", 5);
    assert.match(last, download);
    assert.deepEqual(stable, ["gh release view v1.2.3", "gh api repos/o/r/commits/v1.2.3", onMain, "gh api repos/o/r/releases/latest"]);
    const [first, ...nightly] = before(NIGHTLY, 9);
    assert.match(first, download);
    const [feeds, older] = ["e".repeat(40), "f".repeat(40)];
    assert.deepEqual(nightly, [
      `gh release view v${NIGHTLY}`, `gh api repos/o/r/git/matching-refs/tags/v${NIGHTLY}`, onMain, `gh api repos/o/r/commits/${COMMIT}/check-runs?check_name=ci-merge-gate&per_page=100`,
      "gh api repos/o/r/branches/feeds", `gh api repos/o/r/contents/nightly.json?ref=${feeds}`, `gh api repos/o/r/contents/nightly-commit.txt?ref=${feeds}`, `gh api repos/o/r/compare/${older}...${COMMIT}`,
    ]);
  });

  it("touches nothing on GitHub in a dry run", (t) => {
    const { ran, world, sign, changed } = stage(t);
    sign({ isDry: true });
    assert.deepEqual([writes(ran), changed(), existsSync(world.work)], [[], [], false]);
  });

  it("refuses what is not as the workflow left it, and changes nothing", (t) => {
    const refusals = [
      ["is out already", {}, ({ release }) => (release.isDraft = false)],
      ["another commit than the one that was built", { commit: OTHER_COMMIT }],
      ["Neither the draft nor its notes say", {}, ({ release }) => (release.body = "Somebody wrote other notes.")],
      ["another commit than the one that was built", {}, ({ release }) => (release.targetCommitish = OTHER_COMMIT)],
      ["Stable has 1.2.3 already", { latest: () => "v1.2.3" }],
      ["Stable has 1.10.0 already", { latest: () => "v1.10.0" }],
      ["is no tag", { latest: () => "" }],
      ...[403, 500, 502].map((status) => [`HTTP ${status}`, { latest: () => refusedBy(status) }]),
      ["is a prerelease, and that is wrong for stable", {}, ({ release }) => (release.isPrerelease = true)],
      ["knows no commit", { commit: "" }],
      ["not on main", { onMain: "diverged" }],
      ["not Spaghettisoft's", { identities: listed(OTHER) }],
      ["is not the file", {}, ({ own }) => writeFileSync(own("linux_x86_64.deb"), "other")],
      ["has not the 8 files", {}, ({ own }) => rmSync(own("aur.tar.gz"))],
      ["for x86_64 arm64", { chips: "x86_64 arm64" }],
      ["Apple says Invalid", { verdict: "Invalid" }],
      ["lost its entitlements", { entitlements: (() => { let left = 1; return () => (left-- > 0 ? "<plist/>" : ""); })() }],
    ];
    for (const [why, more, change] of refusals) {
      const all = stage(t, { more });
      change?.(all);
      assert.throws(() => all.sign({ isPublishing: true }), new RegExp(why), why);
      assert.deepEqual([writes(all.ran), all.told], [[], []], why);
      if (all.world.work) assert.equal(existsSync(all.world.work), false, why);
    }
    // Another key would leave every installed copy unable to update.
    const { sign, ran, pubkey } = stage(t);
    assert.throws(() => sign({ key: readKey(generateKey().secret) }), /another key/);
    assert.throws(() => sign({ pubkey: generateKey().pubkey }), /not the key that ALM_UPDATER_PUBKEY/);
    assert.ok(!ran.some((line) => line.startsWith("codesign")));
    sign({ pubkey, isDry: true });
  });

  it("looks again after Apple's answer, and at what GitHub has in the end", (t) => {
    const published = stage(t);
    published.world.onNotarize = () => (published.release.isDraft = false);
    assert.throws(() => published.sign({ isPublishing: true }), /is out already/);
    assert.deepEqual(writes(published.ran), []);
    const broken = stage(t);
    broken.world.onUpload = () => writeFileSync(broken.own("macos_aarch64.dmg"), "half");
    assert.throws(() => broken.sign({ isPublishing: true }), /macos_aarch64\.dmg is not the file/);
    assert.equal(broken.release.isDraft, true);
  });

  it("says how to go on when only the nightly feed is missing", (t) => {
    const { sign, release } = stage(t, { more: { tellFails: true } });
    assert.throws(() => sign({ isPublishing: true }), /is out, but [^]*no network[^]*node scripts\/nightly-feed\.mjs/);
    assert.equal(release.isDraft, false);
  });
});

describe("the command", () => {
  it("wants a tag, a Mac and a key", () => {
    const script = fileURLToPath(new URL("sign-mac-release.mjs", import.meta.url));
    const run = (...args) => {
      const { TAURI_SIGNING_PRIVATE_KEY: _, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: __, ...env } = process.env;
      const { status, stderr } = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
      return [status, stderr];
    };
    for (const args of [[], ["v1.2.3", "v1.2.4"], ["v1.2.3", "--dry-run", "--publish"], ["v1.2.3", "--repo", "x"], ["v1.2.3", "--latest-draft"], ["--latest-draft", "--dry-run", "--publish"]]) assert.match(run(...args).join(), /^1,Usage/, args.join(" "));
    assert.match(run("latest").join(), /^1,"latest" is no tag/);
    for (const args of [["v1.2.3"], [`v${NIGHTLY}`], ["--latest-draft"]]) assert.match(run(...args).join(), process.platform === "darwin" ? /^1,TAURI_SIGNING_PRIVATE_KEY has no key/ : /^1,Only a Mac/);
  });
});
