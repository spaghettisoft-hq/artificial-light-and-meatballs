// Every word that should be caught is put together while the tests run, so this file passes the check itself.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isForbiddenPath, parseDenylist, scanCommit, scanFile, scanText } from "./check-public-hygiene.mjs";

const script = fileURLToPath(new URL("check-public-hygiene.mjs", import.meta.url));
const rulesOf = (found) => found.map(({ rule }) => rule);
const inText = (text, options) => rulesOf(scanText(text, options));
const word = (...parts) => parts.join("");
const at = (user, ...host) => `${user}@${word(...host)}`;

describe("the structural rules", () => {
  const bad = {
    tailnetHost: ["box.some-net.", "ts.net"],
    tailnetId: ["tail", "1a2b3c"],
    cgnat: ["100.", "101.102.103"],
    tailscaleV6: ["fd7a:115c", ":a1e0:ab12:4843:cd96"],
    homeMac: ["/Users", "/somebody/dev"],
    homeLinux: ["/home", "/somebody/dev"],
    homeWin: ["C:\\Users", "\\Somebody\\dev"],
    agentProfile: [".claude", "-somebody"],
    infraHost: ["nuc", "-i5-16"],
    legacyBrand: ["IL", "M"],
    legacyName: ["indus", "trial  Light"],
    email: ["somebody", "@", "gmail.com"],
    svgEditor: ["sodipodi", ":docname=\"a.svg\""],
  };
  for (const [rule, parts] of Object.entries(bad)) {
    it(`find ${rule}, and say on which line`, () => {
      assert.deepEqual(scanText(`fine\nsee ${word(...parts)} here\nfine`), [{ line: 2, rule }]);
    });
  }

  it("find the other spellings too", () => {
    for (const text of [word("mini", "-m4-16"), word("the N", "UC here")]) assert.deepEqual(inText(text), ["infraHost"]);
    for (const text of [word("il", "m-api"), word("Il", "m"), word("open", "Il", "m()"), word("my_", "IL", "M")]) {
      assert.deepEqual(inText(text), ["legacyBrand"], text);
    }
    assert.deepEqual(inText(word("D:/", "Users/", "somebody/x")).sort(), ["homeMac", "homeWin"]);
    assert.deepEqual(scanText(word("a\nindus", "trial\nlight")), [{ line: 2, rule: "legacyName" }]);
  });

  it("leave ordinary words, examples and documentation addresses alone", () => {
    const fine = [
      "film Film FILM filmstrip untilMs untilMark helm ilmenite",
      word("studio.example.", "ts.net"),
      "100.64.0.1 127.0.0.1 192.0.2.1 100.200.1.1 1.100.70.1.1 100.128.0.1",
      "tailwind tailored tail tailed detail12345",
      "/Users/you/dev /Users/runner/work /Users/Shared /home/runner/work /home/user C:\\Users\\runneradmin\\x C:/Users/you",
      "https://example.com/home/page docs/home/page",
      ".claude/skills .claude-plugin/x claude-5",
      "a@example.com b@studio.example c@some.test 1+me@users.noreply.github.com noreply@github.com git@github.com support@github.com",
      "actions/checkout@v7.0.1 react@19.3.1 @types/node",
      "nuclear nuc minimum",
    ];
    for (const text of fine) assert.deepEqual(inText(text), [], text);
  });

  it("skip checksums in a lockfile, and nothing else there", () => {
    const hash = `"integrity": "sha512-ab/${word("IL", "M")}/cd+ef=="`;
    assert.deepEqual(inText(hash, { path: "apps/web/package-lock.json" }), []);
    assert.deepEqual(inText(hash, { path: "notes.md" }), ["legacyBrand"]);
    assert.deepEqual(inText(`"name": "${word("il", "m-web")}"`, { path: "package-lock.json" }), ["legacyBrand"]);
  });
});

describe("the private list", () => {
  it("takes words, expressions, comments and exceptions", () => {
    const denylist = parseDenylist("# people\n\nZebra.Corp\r\nre:\\bqxz\\b  except:docs/names.md,b.md\n");
    assert.deepEqual(denylist.map(({ line }) => line), [3, 4]);
    assert.deepEqual(inText("the zebra.corp way", { denylist }), ["private-term #3"]);
    assert.deepEqual(inText("zebraXcorp aqxzb", { denylist }), []);
    assert.deepEqual(scanText("a\nb QXZ c", { denylist, path: "a.md" }), [{ line: 2, rule: "private-term #4" }]);
    assert.deepEqual(inText("b QXZ c", { denylist, path: "docs/names.md" }), []);
  });

  it("refuses an entry that is too short, broken or matches everything, without repeating it", () => {
    for (const entry of ["qxz", "re:(qxzw", "re:q*"]) {
      assert.throws(() => parseDenylist(`# one\n${entry}`), (error) => /^Line 2 /.test(error.message) && !error.message.includes(entry.replace("re:", "")));
    }
  });
});

describe("commits", () => {
  const ok = "123+some-body@users.noreply.github.com";
  const by = (email, message = "Add a thing", options) => scanCommit({ people: [["author", "Somebody", email], ["committer", "GitHub", "noreply@github.com"]], message }, options);
  const relaxed = { isStrict: false };

  it("may only carry addresses that GitHub hides, the strict way", () => {
    for (const email of [ok, "somebody@users.noreply.github.com", "30884306+SpaghettiJedi@users.noreply.github.com", "49699333+dependabot[bot]@users.noreply.github.com", "support@github.com"]) assert.deepEqual(by(email), []);
    for (const email of ["", "me@example.com", `x${ok}.evil.example`, word("me", "@", "studio.local")]) assert.deepEqual(by(email), ["author-email"], email);
  });

  it("are read whole: names, trailers and messages", () => {
    assert.deepEqual(by(ok, `Add a thing\n\nCo-Authored-By: A <${ok}>\nSigned-off-by: B <noreply@github.com>`), []);
    assert.deepEqual(by(ok, "Add a thing\n\nco-authored-by: A <a@example.com>"), ["trailer-email"]);
    assert.deepEqual(by(ok, "Add a thing\n\nSigned-off-by: nobody"), ["trailer-email"]);
    assert.deepEqual(by(ok, `Fix ${word("/Users", "/somebody")}`), ["homeMac"]);
    const denylist = parseDenylist("zebracorp");
    assert.deepEqual(scanCommit({ people: [["author", "Zebracorp Bot", ok]], message: "x" }, { denylist }), ["private-term #1"]);
  });

  it("never credit an AI coding agent, either way", () => {
    const vendor = at("noreply", "anthropic", ".com");
    for (const isStrict of [true, false]) {
      const finds = (found, why) => assert.ok(found.includes("aiAttribution"), why);
      for (const who of [`Claude <${vendor}>`, `Claude Opus 4.5 <${ok}>`, `Codex <${at("codex", "openai", ".com")}>`, `Codex <${ok}>`, `Somebody <${vendor}>`,
        "Copilot <198982749+Copilot@users.noreply.github.com>", `Cursor <${at("cursoragent", "cursor", ".com")}>`, "gemini-cli[bot] <1+gemini-cli[bot]@users.noreply.github.com>", `Antigravity <${ok}>`]) {
        for (const key of ["Co-authored-by", "Co-Authored-By", "Authored-by", "Signed-off-by"]) finds(by(ok, `Add a thing\n\n${key}: ${who}`, { isStrict }), `${key}: ${who}`);
      }
      finds(by(vendor, "Add a thing", { isStrict }), "an address");
      for (const role of ["author", "committer"]) finds(scanCommit({ people: [[role, "Claude Code", ok]], message: "x" }, { isStrict }), role);
    }
    assert.ok(by(vendor).includes("author-email"), "the address isn't on the list of hidden ones either");
  });

  it("may talk about AI coding agents", () => {
    for (const isStrict of [true, false]) {
      for (const message of ["feat: add Claude and Codex CLI runners", "Support Codex OAuth\n\nCursor, Copilot and Gemini: later. Claude Code signs with Co-authored-by: lines.\nBlocked-by: Claude CLI login",
        `Move the cursor\n\nCo-authored-by: Claudette Cursorio <${ok}>`]) {
        assert.deepEqual(by("30884306+SpaghettiJedi@users.noreply.github.com", message, { isStrict }), [], message);
      }
    }
  });

  const personal = word("jane.doe", "@", "gmail.com");

  it("may carry an ordinary address, the relaxed way", () => {
    for (const email of [ok, personal, at("Me+git", "mail.example.co.uk"), word("joe", "@", "mini.com"), "support@github.com"]) {
      assert.deepEqual(by(email, "Add a thing", relaxed), [], email);
      for (const key of ["Co-authored-by", "Signed-off-by", "Reviewed-by", "Cc"]) assert.deepEqual(by(ok, `Add a thing\n\n${key}: Jane <${email}>`, relaxed), [], `${key} ${email}`);
    }
    assert.deepEqual(by(ok, `Add a thing\n\nReviewed-by: Jane <${personal}>`), ["trailer-email"]);
    assert.deepEqual(by(ok, "Add a thing\n\nReviewed-by: Jane\nAcked-by: @jane\nFixed-by: #12"), []);
    assert.deepEqual(by(ok, `Write to ${personal} about it`, relaxed), ["email"], "only as an author or in a trailer");
  });

  it("never carry an address from a private machine or network", () => {
    const bad = [
      "", "somebody", "somebody@studio", "somebody@studio.(none)", "somebody@10.0.0.5", "somebody@localhost", "root@example.com", "agents@example.com",
      word("somebody@", "box.some-net.", "ts.net"), at("somebody", "studio.local"), at("somebody", "build.internal"), at("somebody", "studio.lan"), at("somebody", "router.home.arpa"),
      at("somebody", "nuc", "-i5-16.example.com"), at("somebody", "N", "UC-i5-16.example.com"), at("somebody", "mini", "-m4-16.example.com"),
      at("somebody", "janes-mac-mini.example.net"), at("somebody", "Janes-MacBook-Pro.example.net"), at("somebody", "ip-10-0-0-5.example.net"),
    ];
    for (const email of bad) {
      assert.deepEqual(by(email, "Add a thing", relaxed), ["author-email"], email);
      assert.ok(by(ok, `Add a thing\n\nSigned-off-by: Jane <${email}>`, relaxed).includes("trailer-email"), email);
    }
    assert.ok(by(ok, `Add a thing\n\nCo-authored-by: Jane <${ok}> (${at("somebody", "studio.local")})`, relaxed).includes("trailer-email"));
  });

  it("are held against the private list in every address, either way", () => {
    const denylist = parseDenylist("zebracorp\nre:^jane\\.");
    for (const isStrict of [true, false]) {
      for (const role of ["author", "committer", "tagger"]) {
        assert.ok(scanCommit({ people: [[role, "Jane", "me@zebracorp.example"]], message: "x" }, { denylist, isStrict }).includes("private-term #1"), role);
      }
      assert.deepEqual(by("1+zebracorp@users.noreply.github.com", "x", { denylist, isStrict }), ["private-term #1"]);
      for (const key of ["Co-authored-by", "Signed-off-by", "Acked-by"]) {
        const found = by(ok, `x\n\n${key}: Jane <jane.d@zebracorp.example>`, { denylist, isStrict });
        assert.ok(found.includes("private-term #1") && found.includes("private-term #2"), key);
      }
    }
  });
});

// Real enough to walk: a PNG's chunks, without pictures in them.
const chunk = (kind, data = "") => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([size, Buffer.from(kind + data, "latin1"), Buffer.alloc(4)]);
};
const png = (...extra) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", "x".repeat(13)), ...extra, chunk("IDAT", "abc"), chunk("IEND")]);
const segment = (marker, data = "") => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, Buffer.from(data, "latin1")]);
};
const jpeg = (...extra) => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, "JFIF"), segment(0xda, "abc"), Buffer.from([1, 0xff, 0, 0xff, 0xd0, 2]), ...extra, Buffer.from([0xff, 0xd9])]);
const webp = (...kinds) => {
  const body = Buffer.concat([Buffer.from("WEBP"), ...kinds.map((kind) => Buffer.concat([Buffer.from(kind), Buffer.from([3, 0, 0, 0, 1, 2, 3, 0])]))]);
  const head = Buffer.from("RIFF\0\0\0\0");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
const inFile = (path, bytes) => rulesOf(scanFile(path, Buffer.from(bytes)));

describe("files", () => {
  it("with secrets, recordings or databases in them are known by name", () => {
    for (const path of [".env", "a/.env.local", "a/b.KEY", "x.pem", "x.p8", "x.mobileprovision", "id_rsa", "a/id_ed25519.pub", "a/.DS_Store", "x.mp4", "x.sql.gz", "x.sqlite", "x.har"]) {
      assert.equal(isForbiddenPath(path), true, path);
    }
    for (const path of [".env.example", "keys.ts", "a/key.md", "environment.md", "database.rs"]) assert.equal(isForbiddenPath(path), false, path);
    assert.deepEqual(inFile("a/.env", "X=1"), ["forbidden-file"]);
  });

  it("are text, or one of a few binary kinds, and never huge", () => {
    assert.deepEqual(inFile("a.md", "Fine – really"), []);
    assert.deepEqual(inFile("a.bin", "a\0b"), ["binary-file"]);
    assert.deepEqual(inFile("a.txt", [0xc3, 0x28]), ["binary-file"]);
    assert.deepEqual(rulesOf(scanFile("a.md", { length: 6_000_000 })), ["too-big"]);
  });

  it("have clean names", () => assert.deepEqual(inFile(`docs/${word("il", "m")}.md`, "x"), ["path legacyBrand"]));

  it("that are fonts hold letters and nothing else", () => {
    const font = (table, more = "") => {
      const head = Buffer.alloc(28);
      head.writeUInt32BE(0x00010000, 0);
      head.writeUInt16BE(1, 4);
      head.write(table, 12, "latin1");
      head.writeUInt32BE(28, 20);
      head.writeUInt32BE(5, 24);
      return Buffer.concat([head, Buffer.from(`abcde\0\0\0${more}`)]);
    };
    assert.deepEqual(inFile("a.ttf", font("glyf")), []);
    assert.deepEqual(inFile("a.ttf", font("FFTM")), ["ttf-table"]);
    assert.deepEqual(inFile("a.ttf", font("glyf", "more")), ["ttf-trailing-bytes"]);
    assert.deepEqual(inFile("a.ttf", font("glyf").subarray(0, 30)), ["ttf-broken"]);
    assert.deepEqual(inFile("a.ttf", "not a font"), ["ttf-broken"]);
  });

  it("that are fonts have nothing hidden before, between or under their tables", () => {
    const font = (...tables) => {
      const bytes = Buffer.alloc(200);
      bytes.writeUInt32BE(0x00010000, 0);
      bytes.writeUInt16BE(tables.length, 4);
      for (const [index, [table, start, length]] of tables.entries()) {
        const at = 12 + index * 16;
        bytes.write(table, at, "latin1");
        bytes.writeUInt32BE(start, at + 8);
        bytes.writeUInt32BE(length, at + 12);
      }
      return bytes;
    };
    // The directory of two tables ends at 44.
    assert.deepEqual(inFile("a.ttf", font(["glyf", 44, 53], ["head", 100, 100])), []);
    assert.deepEqual(inFile("a.ttf", font(["glyf", 100, 100], ["head", 44, 53])), [], "in any order");
    assert.deepEqual(inFile("a.ttf", font(["glyf", 80, 20], ["head", 100, 100])), ["ttf-hidden-bytes"], "before the first");
    assert.deepEqual(inFile("a.ttf", font(["glyf", 44, 20], ["head", 100, 100])), ["ttf-hidden-bytes"], "between two");
    assert.deepEqual(inFile("a.ttf", font(["glyf", 44, 100], ["head", 100, 100])), ["ttf-broken"], "one over another");
    assert.deepEqual(inFile("a.ttf", font(["glyf", 0, 100], ["head", 100, 100])), ["ttf-broken"], "over the directory");
    assert.deepEqual(inFile("a.ttf", font(["glyf", 44, 56], ["head", 100, 101])), ["ttf-broken"], "past the end");

    const real = readFileSync(new URL("../engines/fonts/JetBrainsMono-Regular.ttf", import.meta.url));
    assert.deepEqual(inFile("a.ttf", real), []);
    // The same font with a kilobyte slipped in after its directory, and every table moved along.
    const directoryEnd = 12 + real.readUInt16BE(4) * 16;
    const stuffed = Buffer.concat([real.subarray(0, directoryEnd), Buffer.alloc(1024, "x"), real.subarray(directoryEnd)]);
    for (let at = 12; at < directoryEnd; at += 16) stuffed.writeUInt32BE(real.readUInt32BE(at + 8) + 1024, at + 8);
    assert.deepEqual(inFile("a.ttf", stuffed), ["ttf-hidden-bytes"]);
  });

  it("that are PNGs hold a picture and nothing else", () => {
    assert.deepEqual(inFile("a.png", png(chunk("sRGB", "\0"), chunk("pHYs", "x".repeat(9)))), []);
    for (const kind of ["tEXt", "iTXt", "zTXt", "eXIf", word("ca", "BX")]) assert.deepEqual(inFile("a.png", png(chunk(kind, "who"))), ["png-chunk"], kind);
    assert.deepEqual(inFile("a.png", Buffer.concat([png(), Buffer.from("more")])), ["png-trailing-bytes"]);
    assert.deepEqual(inFile("a.png", png().subarray(0, 40)), ["png-broken"]);
    assert.deepEqual(inFile("a.png", "not a png"), ["png-broken"]);
  });

  it("that are JPEGs carry no EXIF, credentials or comments, also after the first scan", () => {
    assert.deepEqual(inFile("a.jpg", jpeg(segment(0xc4, "x"), segment(0xda, "abc"))), []);
    for (const marker of [0xe1, 0xeb, 0xed, 0xfe]) assert.deepEqual(inFile("a.jpeg", jpeg(segment(marker, "who"))), ["jpeg-metadata"]);
    assert.deepEqual(inFile("a.jpg", Buffer.concat([jpeg(), Buffer.from("x")])), ["jpeg-trailing-bytes"]);
  });

  it("that are WebPs or icons carry no metadata", () => {
    assert.deepEqual(inFile("a.webp", webp("VP8X", "VP8 ")), []);
    for (const kind of ["EXIF", "XMP "]) assert.deepEqual(inFile("a.webp", webp("VP8X", "VP8 ", kind)), ["webp-chunk"]);
    assert.deepEqual(inFile("a.ico", Buffer.concat([Buffer.from("\0\0\u0001\0"), png()])), []);
    assert.deepEqual(inFile("a.icns", Buffer.concat([Buffer.from("icns"), png(chunk("tEXt", "who"))])), ["png-chunk"]);
    assert.deepEqual(inFile("a.ico", `x${word("c2", "pa")}x`), ["embedded-metadata"]);
  });
});

describe("the command", () => {
  const folder = mkdtempSync(join(tmpdir(), "alm-hygiene-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  // Inside a hook Git sets variables that would point at the outer repository. No list of this machine's either.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|ALM_HYGIENE|PUBLIC_HYGIENE|GITHUB_)/.test(name)));
  const env = { ...clean, HOME: folder, USERPROFILE: folder, GIT_CONFIG_GLOBAL: join(folder, "none"), GIT_CONFIG_NOSYSTEM: "1" };
  const SECRET = word("zebra", "corp");
  const LINE = `we met ${SECRET} on Tuesday`;
  const EMAIL = "1+somebody@users.noreply.github.com";
  const ZERO = "0".repeat(40);
  let made = 0;

  function repo() {
    const cwd = join(folder, `repo-${(made += 1)}`);
    mkdirSync(cwd);
    const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.name", "Somebody");
    git("config", "user.email", EMAIL);
    const write = (path, text) => {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    };
    const commit = (path, text, message = "Change it", ...more) => {
      write(path, text);
      git("add", "--all");
      git("commit", "--quiet", "--message", message, ...more);
      return git("rev-parse", "HEAD");
    };
    const check = (args, { input = "", ...extra } = {}) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: "utf8", env: { ...env, ...extra } });
      return { status, said: stdout + stderr };
    };
    return { cwd, git, write, commit, check };
  }
  const withList = { PUBLIC_HYGIENE_DENYLIST: `# people\n${SECRET}` };
  /** Says where, and never what. */
  const hides = (said) => {
    assert.doesNotMatch(said, new RegExp(SECRET, "i"));
    assert.doesNotMatch(said, /Tuesday/);
  };

  it("reads the working tree before anything is committed, and not what Git ignores", () => {
    const { write, check } = repo();
    write(".gitignore", "ignored\n");
    write("ignored", LINE);
    write("a.md", "fine\n");
    assert.equal(check(["--working-tree"], withList).status, 0);
    write("deep/a file.md", `fine\n${LINE}\n`);
    const { status, said } = check(["--working-tree"], withList);
    assert.equal(status, 1);
    assert.match(said, /^deep\/a file\.md:2 private-term #2$/m);
    hides(said);
  });

  it("hides a name that is private itself", () => {
    const { commit, check } = repo();
    commit(`${SECRET}.md`, `${word("/Users", "/somebody")}`);
    for (const mode of ["--working-tree", "--tree"]) {
      const { status, said } = check([mode], withList);
      assert.equal(status, 1);
      assert.match(said, /<hidden name.*> path private-term #2/);
      hides(said);
    }
  });

  it("works without a list, unless one is required", () => {
    const { commit, check } = repo();
    commit("a.md", LINE);
    const { status, said } = check(["--tree"]);
    assert.equal(status, 0);
    assert.match(said, /No private list/);
    assert.match(check(["--tree"], { GITHUB_ACTIONS: "true" }).said, /^::notice::/);
    assert.equal(check(["--tree"], { ALM_HYGIENE_REQUIRE_DENYLIST: "1" }).status, 2);
    assert.equal(check(["--tree"], { ALM_HYGIENE_REQUIRE_DENYLIST: "1", PUBLIC_HYGIENE_DENYLIST: "# nothing\n" }).status, 2);
    assert.equal(check(["--tree"], { ALM_HYGIENE_DENYLIST_FILE: join(folder, "gone") }).status, 2);
  });

  it("reads the list from a file first, then the environment, then the home folder", () => {
    const { commit, check } = repo();
    commit("a.md", LINE);
    const file = join(folder, "list.txt");
    writeFileSync(file, "something else");
    assert.equal(check(["--tree"], { ...withList, ALM_HYGIENE_DENYLIST_FILE: file }).status, 0);
    const home = join(folder, "home");
    mkdirSync(join(home, ".config/alm"), { recursive: true });
    writeFileSync(join(home, ".config/alm/public-hygiene-denylist.txt"), SECRET);
    assert.equal(check(["--tree"], { HOME: home, USERPROFILE: home }).status, 1);
  });

  it("finds what a later commit in the range took out again, and who wrote it", () => {
    const { git, commit, check } = repo();
    const start = commit("a.md", "fine\n");
    const bad = commit("b.md", LINE);
    commit("b.md", "fine\n", LINE);
    const named = git("rev-parse", "HEAD");
    commit("c.md", "fine\n", "Fine", `--author=Me <${at("me", "studio.local")}>`);
    assert.equal(check(["--tree"], withList).status, 0);
    const { status, said } = check(["--range", `${start}..HEAD`], withList);
    assert.equal(status, 1);
    assert.match(said, /^b\.md:1 private-term #2$/m);
    assert.match(said, new RegExp(`^${named} commit-metadata private-term #2$`, "m"));
    assert.match(said, /^[0-9a-f]{40} commit-metadata author-email$/m);
    hides(said);
    assert.equal(check(["--range", `${start}..${start}`], withList).status, 0);
    assert.equal(check(["--range", bad], withList).status, 1);
  });

  it("reads both sides of a merge, and what the merge itself wrote", () => {
    const { git, commit, check } = repo();
    const start = commit("a.md", "fine\n");
    git("checkout", "--quiet", "-b", "side");
    commit("side.md", "fine\n");
    git("checkout", "--quiet", "main");
    commit("main.md", "fine\n");
    git("merge", "--quiet", "--no-commit", "side");
    commit("merged.md", LINE, "Merge");
    assert.match(check(["--range", `${start}..HEAD`], withList).said, /^merged\.md:1 private-term #2$/m);
  });

  it("checks what a push sends: new branches whole, known ones from where they were", () => {
    const { git, commit, check } = repo();
    const old = commit("a.md", LINE);
    const tip = commit("a.md", "fine\n");
    const push = (...rows) => check(["--pre-push"], { ...withList, input: rows.map((row) => `${row.join(" ")}\n`).join("") });
    assert.equal(push(["refs/heads/main", tip, "refs/heads/main", old]).status, 0);
    const { status, said } = push(["refs/heads/main", tip, "refs/heads/main", ZERO]);
    assert.equal(status, 1);
    hides(said);
    assert.equal(push(["refs/heads/main", tip, "refs/heads/main", "a".repeat(40)]).status, 1, "a remote commit that isn't here");
    assert.equal(push(["(delete)", ZERO, "refs/heads/main", old]).status, 0);
    assert.equal(push().status, 0);
    assert.match(push(["HEAD", tip, `refs/heads/${SECRET}`, old]).said, /ref-name private-term #2/);
    assert.equal(push(["nonsense"]).status, 2);

    git("tag", "--annotate", "v1", "--message", LINE);
    const tag = git("rev-parse", "v1");
    assert.match(push(["refs/tags/v1", tag, "refs/tags/v1", old]).said, new RegExp(`^${tag} commit-metadata private-term #2$`, "m"));
  });

  it("takes a contributor's own address in a range, and only a hidden one in a push", () => {
    const { git, commit, check } = repo();
    const start = commit("a.md", "fine\n");
    const personal = word("jane.doe", "@", "gmail.com");
    const push = () => check(["--pre-push"], { input: `refs/heads/main ${git("rev-parse", "HEAD")} refs/heads/main ${start}\n` });
    commit("b.md", "fine\n", "Bump it\n\nSigned-off-by: dependabot[bot] <support@github.com>", "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>");
    assert.equal(push().status, 0);
    commit("c.md", "fine\n", `Fine\n\nCo-authored-by: Jane <${personal}>`, `--author=Jane <${personal}>`);
    assert.equal(check(["--range", `${start}..HEAD`]).status, 0);
    for (const { status, said } of [push(), check(["--range", `${start}..HEAD`, "--strict-commit-email"])]) {
      assert.equal(status, 1);
      assert.match(said, /^[0-9a-f]{40} commit-metadata author-email$/m);
      assert.match(said, /^[0-9a-f]{40} commit-metadata trailer-email$/m);
      assert.ok(!said.includes(personal));
    }
  });

  it("stops a machine's address in a range, and never repeats it", () => {
    for (const email of [word("somebody@", "box.some-net.", "ts.net"), "agents@example.com", at("somebody", "Studio-7.local"), at("somebody", "studio-7")]) {
      const { commit, check } = repo();
      const start = commit("a.md", "fine\n");
      commit("b.md", "fine\n", "Fine", `--author=Me <${email}>`);
      const { status, said } = check(["--range", `${start}..HEAD`]);
      assert.equal(status, 1, email);
      assert.match(said, /^[0-9a-f]{40} commit-metadata author-email$/m);
      assert.ok(!said.includes(email));
    }
  });

  it("finds the private list in every address of a commit, and repeats neither", () => {
    const email = `jane@${SECRET}.example`;
    const cases = [
      ({ commit }) => commit("b.md", "fine\n", "Fine", `--author=Jane <${email}>`),
      ({ git, commit }) => {
        git("config", "user.email", email);
        commit("b.md", "fine\n", "Fine", `--author=Jane <${EMAIL}>`);
      },
      ({ commit }) => commit("b.md", "fine\n", `Fine\n\nCo-authored-by: Jane <${email}>`),
      ({ commit }) => commit("b.md", "fine\n", `Fine\n\nSigned-off-by: Jane <${email}>`),
    ];
    for (const make of cases) {
      const made = repo();
      const start = made.commit("a.md", "fine\n");
      make(made);
      const tip = made.git("rev-parse", "HEAD");
      for (const { status, said } of [
        made.check(["--range", `${start}..HEAD`], withList),
        made.check(["--pre-push"], { ...withList, input: `refs/heads/main ${tip} refs/heads/main ${start}\n` }),
      ]) {
        assert.equal(status, 1);
        assert.match(said, new RegExp(`^${tip} commit-metadata private-term #2$`, "m"));
        hides(said);
        assert.ok(!said.includes("jane@"));
      }
      assert.equal(made.check(["--range", `${start}..HEAD`]).status, 0, "an ordinary address without the list");
    }
  });

  it("looks for secrets only in what a real push sends", { skip: process.platform === "win32" && "the hook is a shell script" }, () => {
    const { cwd, git, write, commit } = repo();
    // Says what it was asked to read, in place of gitleaks.
    const [bin, log, remote] = ["bin", "asked", "remote.git"].map((name) => join(folder, `hook-${name}`));
    mkdirSync(bin);
    writeFileSync(join(bin, "gitleaks"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`, { mode: 0o755 });
    git("init", "--quiet", "--bare", remote);
    git("config", "core.hooksPath", "scripts/git-hooks");
    write("a.md", "fine\n");
    for (const file of ["check-public-hygiene.mjs", "git-hooks/pre-push"]) cpSync(join(dirname(script), file), join(cwd, "scripts", file));
    const tip = commit("b.md", "fine\n");
    // A tool's own ref, with something in it that is never sent.
    git("update-ref", "refs/tool/checkpoint", commit("c.md", LINE));
    git("reset", "--quiet", "--hard", tip);
    const push = (...refs) => spawnSync("git", ["push", "--quiet", remote, ...refs], { cwd, encoding: "utf8", env: { ...env, ...withList, PATH: `${bin}${delimiter}${env.PATH}` } });
    const sent = push("main", "main:other");
    assert.equal(sent.status, 0, sent.stderr);
    assert.match(readFileSync(log, "utf8"), new RegExp(`^--log-opts=${tip} ${tip}$`, "m"));
    rmSync(log);
    assert.equal(push("--delete", "other").status, 0);
    assert.equal(existsSync(log), false, "nothing is sent");
    const stopped = push("refs/tool/checkpoint:refs/heads/leak");
    assert.equal(stopped.status, 1);
    hides(stopped.stderr);
  });

  const credits = [`Claude <${at("noreply", "anthropic", ".com")}>`, `Codex <${at("codex", "openai", ".com")}>`].map((who) => `Fine\n\nCo-authored-by: ${who}`);

  it("stops an AI agent's credit in a range and in a push", () => {
    for (const message of credits) {
      const { commit, check } = repo();
      const start = commit("a.md", "fine\n");
      const tip = commit("b.md", "fine\n", message);
      for (const { status, said } of [check(["--range", `${start}..HEAD`]), check(["--pre-push"], { input: `refs/heads/main ${tip} refs/heads/main ${start}\n` })]) {
        assert.equal(status, 1);
        assert.match(said, new RegExp(`^${tip} commit-metadata aiAttribution$`, "m"));
      }
    }
  });

  it("reads a message before it is committed, without Git's comments and diff", () => {
    const { cwd, write, check } = repo();
    const read = (text) => {
      write("message", text);
      return check(["--commit-msg", join(cwd, "message")], withList);
    };
    for (const message of credits) {
      const { status, said } = read(message);
      assert.equal(status, 1);
      assert.match(said, /^message commit-metadata aiAttribution$/m);
    }
    assert.equal(read("feat: add Claude and Codex CLI runners\n").status, 0);
    assert.equal(read(`Fine\n\nSigned-off-by: Jane <${word("jane.doe", "@", "gmail.com")}>`).status, 0, "the push is what asks for a hidden address");
    assert.match(read(`Fix ${word("/Users", "/somebody")}`).said, /^message commit-metadata homeMac$/m);
    const { status, said } = read(LINE);
    assert.equal(status, 1);
    hides(said);
    assert.equal(read(`Fine\n\n# ${LINE}\n# ------------------------ >8 ------------------------\n+${LINE}\n+${credits[0]}\n`).status, 0);
    assert.equal(check(["--commit-msg", join(cwd, "gone")]).status, 2);
    assert.equal(check(["--commit-msg"]).status, 2);
  });

  it("stops a real commit that credits an AI agent", { skip: process.platform === "win32" && "the hook is a shell script" }, () => {
    const { cwd, git, commit } = repo();
    for (const file of ["check-public-hygiene.mjs", "git-hooks/commit-msg"]) cpSync(join(dirname(script), file), join(cwd, "scripts", file));
    git("config", "core.hooksPath", "scripts/git-hooks");
    const tip = commit("a.md", "fine\n", "feat: add Claude and Codex CLI runners");
    for (const message of credits) assert.throws(() => commit("b.md", "fine\n", message), /aiAttribution/);
    assert.equal(git("rev-parse", "HEAD"), tip);
  });

  it("stops when it can't look", () => {
    const { check } = repo();
    assert.equal(check(["--tree"]).status, 2, "nothing is committed");
    assert.equal(check(["--range", "a..b"]).status, 2);
    assert.equal(check([]).status, 2);
    assert.equal(check(["--nope"]).status, 2);
    assert.equal(check(["--range"]).status, 2);
    assert.equal(check(["--range", "HEAD", "--strict"]).status, 2);
    assert.equal(check(["--tree", "--strict-commit-email"]).status, 2);
  });
});
