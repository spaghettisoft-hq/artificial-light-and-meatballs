#!/usr/bin/env node
// Keeps private things out of this public repository: machine names, home folders, addresses,
// credentials files, image metadata and the maintainers' own list of private words.
//
//   node scripts/check-public-hygiene.mjs --working-tree   every file Git would add
//   node scripts/check-public-hygiene.mjs --tree           every file at HEAD
//   node scripts/check-public-hygiene.mjs --range A..B     every blob and commit in a range. One
//                                                          commit instead means its whole history
//   node scripts/check-public-hygiene.mjs --pre-push       what a push would send, from Git's stdin
//   node scripts/check-public-hygiene.mjs --commit-msg F   the message in a file, before Git commits it
//
// A commit's addresses are checked in one of two ways. --pre-push takes only the ones that GitHub hides,
// so that nobody publishes their own by accident. --range takes any ordinary address, because a
// contributor may choose to show theirs, but none that a private machine made up. To hold a range to the
// first way, add --strict-commit-email after it. --commit-msg is as relaxed as --range.
//
// No commit may credit an AI coding agent, as its author, its committer or in a trailer. Every mode that
// reads commits checks that. The rest of a message may name such tools.
//
// The private list is never in Git. It is read from ALM_HYGIENE_DENYLIST_FILE, then from the text in
// PUBLIC_HYGIENE_DENYLIST, then from ~/.config/alm/public-hygiene-denylist.txt. One entry per line:
//
//   # a comment
//   some words                       any case, anywhere, at least 4 characters
//   re:\bword\b                      a regular expression, any case
//   re:\bword\b except:docs/a.md     not looked for in those files (commas between several)
//
// Without a list the structural rules still run. ALM_HYGIENE_REQUIRE_DENYLIST=1 makes that a failure.
//
// CI logs are public, so nothing here ever prints what it matched: only a place and a rule's name.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 5 * 1024 * 1024;
const ZERO = /^0+$/;

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

const HOMES = new Set(["shared", "runner", "you", "name", "user", "example", "alice", "director"]);
const WINDOWS_HOMES = new Set(["runneradmin", "public", "default", "you", "name", "user", "example", "director"]);
const EMAILS = new Set(["git@github.com", "noreply@github.com", "support@github.com"]);
const EMAIL_HOSTS = /^(?:example\.(?:com|org|net)|users\.noreply\.github\.com|(?:.+\.)?(?:example|invalid|test))$/i;

/** What gives a private machine or person away, whoever they are. `allow` sees the match and its groups. */
const STRUCTURAL = [
  { name: "tailnetHost", pattern: /\b(?:[a-z0-9-]+\.)+ts\.net\b/gi, allow: ([host]) => /(?:^|\.)example\.ts\.net$/i.test(host) },
  { name: "tailnetId", pattern: /\btail(?=[0-9a-f]*\d)[0-9a-f]{5,8}\b/gi },
  {
    name: "cgnat",
    pattern: /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?![\d.])/g,
    allow: ([address]) => address.startsWith("100.64.0."),
  },
  { name: "tailscaleV6", pattern: /\bfd7a:115c:a1e0(?::[0-9a-f]{1,4}){3,}/gi },
  { name: "homeMac", pattern: /\/Users\/([A-Za-z0-9._-]+)/g, allow: ([, who]) => HOMES.has(who.toLowerCase()) },
  { name: "homeLinux", pattern: /(?<![\w.-])\/home\/([a-z_][a-z0-9_.-]*)/g, allow: ([, who]) => HOMES.has(who) },
  {
    name: "homeWin",
    pattern: /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}([^\\/\s"'<>]+)/g,
    allow: ([, who]) => WINDOWS_HOMES.has(who.toLowerCase()),
  },
  { name: "agentProfile", pattern: /\.claude-[a-z0-9][a-z0-9-]*/gi, allow: ([folder]) => folder.toLowerCase() === ".claude-plugin" },
  { name: "infraHost", pattern: /\bnuc-[a-z0-9]+(?:-[a-z0-9]+)*\b|\bmini-m\d+-\d+\b|\bNUC\b/g },
  // Case matters: "film" and "untilMs" are ordinary words here. The brackets keep this line from finding itself.
  { name: "legacyBrand", pattern: /(?<![A-Za-z0-9])(?:[iI]lm|I[L]M)(?![a-z0-9])|(?<=[a-z])I[l]m(?![a-z])/g },
  { name: "legacyName", pattern: /industrial\s+light/gi },
  {
    name: "email",
    pattern: /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g,
    allow: ([address, host]) => EMAILS.has(address.toLowerCase()) || EMAIL_HOSTS.test(host),
  },
  { name: "svgEditor", pattern: /(?:sodipodi:docname|inkscape:export-filename)=/g },
];

const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "cargo.lock", "mise.lock"]);
const CHECKSUMS = /\bsha(?:1|256|384|512)-[A-Za-z0-9+/=]+|\b[0-9a-f]{64}\b/g;

/** Every place in a text that breaks a rule, as `{ line, rule }`. The words themselves are left out. */
export function scanText(text, { path = "", denylist = [] } = {}) {
  const body = LOCKFILES.has(basename(path).toLowerCase()) ? text.replace(CHECKSUMS, "") : text;
  const found = [];
  const lineAt = (index) => body.slice(0, index).split("\n").length;
  for (const { name, pattern, allow } of STRUCTURAL) {
    for (const match of body.matchAll(pattern)) if (!allow?.(match)) found.push({ line: lineAt(match.index), rule: name });
  }
  for (const { line, pattern, except } of denylist) {
    if (except.has(path)) continue;
    for (const match of body.matchAll(pattern)) found.push({ line: lineAt(match.index), rule: `private-term #${line}` });
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// The private list
// ---------------------------------------------------------------------------------------------

/** A problem with how this was called, and not with the repository. It exits with 2. */
class Misuse extends Error {}

/** Reads the list. A bad entry stops the check, and is named only by its line. */
export function parseDenylist(text) {
  const entries = [];
  for (const [index, raw] of text.replace(/^﻿/, "").split(/\r?\n/).entries()) {
    const line = index + 1;
    const [, entry, files] = /^(.*?)(?:\s+except:(\S+))?$/.exec(raw.trim());
    if (!entry || entry.startsWith("#")) continue;
    let pattern;
    if (entry.startsWith("re:")) {
      try {
        pattern = new RegExp(entry.slice(3), "gi");
      } catch {
        // JavaScript's own message repeats the pattern.
        throw new Misuse(`Line ${line} of the private list is not a regular expression.`);
      }
      if (pattern.test("")) throw new Misuse(`Line ${line} of the private list matches everything.`);
      pattern.lastIndex = 0;
    } else {
      if ([...entry].length < 4) throw new Misuse(`Line ${line} of the private list is under 4 characters. Use re: with \\b for a short word.`);
      pattern = new RegExp(entry.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"), "gi");
    }
    entries.push({ line, pattern, except: new Set(files?.split(",")) });
  }
  return entries;
}

function loadDenylist(env) {
  const read = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw new Misuse(`The private list can't be read (${error.code}).`);
    }
  };
  let text;
  if (env.ALM_HYGIENE_DENYLIST_FILE) {
    text = read(env.ALM_HYGIENE_DENYLIST_FILE);
    if (text === undefined) throw new Misuse("ALM_HYGIENE_DENYLIST_FILE names a file that isn't there.");
  } else if (env.PUBLIC_HYGIENE_DENYLIST?.trim()) {
    text = env.PUBLIC_HYGIENE_DENYLIST;
  } else {
    text = read(join(homedir(), ".config/alm/public-hygiene-denylist.txt"));
  }
  const entries = parseDenylist(text ?? "");
  if (entries.length === 0) {
    if (env.ALM_HYGIENE_REQUIRE_DENYLIST === "1") throw new Misuse("ALM_HYGIENE_REQUIRE_DENYLIST is set and there is no private list.");
    const notice = "No private list here, so only the structural rules ran. That is normal outside the maintainers' machines.";
    console.log(env.GITHUB_ACTIONS ? `::notice::${notice}` : notice);
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

const BINARY = new Set([".png", ".jpg", ".jpeg", ".webp", ".ico", ".icns", ".woff2", ".ttf"]);
const FORBIDDEN_ENDINGS = [
  ".key", ".pem", ".p8", ".p12", ".pfx", ".mobileprovision", ".jks", ".keystore", ".dump", ".bak", ".sql.gz",
  ".sqlite", ".db", ".har", ".pcap", ".ds_store", ".mp4", ".mov", ".wav", ".zip",
];

/** Whether a file with this name may never be here, whatever is in it. */
export function isForbiddenPath(path) {
  const name = basename(path).toLowerCase();
  if (name.startsWith(".env")) return name !== ".env.example";
  return /^id_(?:rsa|ed25519)/.test(name) || FORBIDDEN_ENDINGS.some((ending) => name.endsWith(ending));
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "sRGB", "gAMA", "cHRM", "pHYs", "sBIT", "bKGD", "iCCP"]);

/** Walks a PNG that starts at `at`. Returns what is wrong, or where it ends. */
function walkPng(bytes, at) {
  let next = at + PNG.length;
  while (next + 12 <= bytes.length) {
    const kind = bytes.toString("latin1", next + 4, next + 8);
    if (!PNG_CHUNKS.has(kind)) return { problem: "png-chunk" };
    next += 12 + bytes.readUInt32BE(next);
    if (kind === "IEND") return next <= bytes.length ? { end: next } : { problem: "png-broken" };
  }
  return { problem: "png-broken" };
}

function checkPng(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG)) return "png-broken";
  const { problem, end } = walkPng(bytes, 0);
  return problem ?? (end === bytes.length ? undefined : "png-trailing-bytes");
}

const JPEG_METADATA = new Set([0xe1, 0xeb, 0xed, 0xfe]); // APP1 (EXIF, XMP), APP11 (C2PA), APP13 (IPTC), COM

function checkJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return "jpeg-broken";
  for (let at = 2; at + 2 <= bytes.length; ) {
    if (bytes[at] !== 0xff) return "jpeg-broken";
    const marker = bytes[at + 1];
    if (marker === 0xff) at += 1; // Padding.
    else if (marker === 0xd9) return at + 2 === bytes.length ? undefined : "jpeg-trailing-bytes";
    else if (JPEG_METADATA.has(marker)) return "jpeg-metadata";
    else {
      if (at + 4 > bytes.length) return "jpeg-broken";
      at += 2 + bytes.readUInt16BE(at + 2);
      // The picture itself follows its header and has no length. It ends at the next real marker.
      if (marker === 0xda) while (at + 1 < bytes.length && (bytes[at] !== 0xff || bytes[at + 1] === 0 || (bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at += 1;
    }
  }
  return "jpeg-broken";
}

const WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

function checkWebp(bytes) {
  if (bytes.length < 12 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return "webp-broken";
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) return "webp-trailing-bytes";
  let at = 12;
  while (at + 8 <= bytes.length) {
    if (!WEBP_CHUNKS.has(bytes.toString("latin1", at, at + 4))) return "webp-chunk";
    const size = bytes.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return at === bytes.length ? undefined : "webp-broken";
}

/** What a font needs to be drawn, and its name and license. An editor's own notes go in other tables. */
const TTF_TABLES = new Set([
  "cmap", "cvt ", "fpgm", "gasp", "GDEF", "glyf", "GPOS", "GSUB", "head", "hhea", "hmtx", "kern", "loca", "maxp", "name", "OS/2", "post", "prep",
]);

function checkTtf(bytes) {
  if (bytes.length < 12 || bytes.readUInt32BE(0) !== 0x00010000) return "ttf-broken";
  const count = bytes.readUInt16BE(4);
  const directoryEnd = 12 + count * 16;
  if (count === 0 || directoryEnd > bytes.length) return "ttf-broken";
  const spans = [];
  for (let at = 12; at < directoryEnd; at += 16) {
    if (!TTF_TABLES.has(bytes.toString("latin1", at, at + 4))) return "ttf-table";
    const start = bytes.readUInt32BE(at + 8);
    const end = start + bytes.readUInt32BE(at + 12);
    if (start < directoryEnd || end > bytes.length) return "ttf-broken";
    spans.push([start, end]);
  }
  // Tables may be anywhere and in any order, so they are walked as they lie. Each may be filled up to a multiple of four.
  spans.sort((one, other) => one[0] - other[0] || one[1] - other[1]);
  let cursor = directoryEnd;
  for (const [start, end] of spans) {
    if (start < cursor) return "ttf-broken";
    if (start - cursor >= 4) return "ttf-hidden-bytes";
    cursor = end;
  }
  return bytes.length - cursor < 4 ? undefined : "ttf-trailing-bytes";
}

const METADATA_MARKS = ["caBX", "c2pa", "jumb", "Exif\0\0", "<x:xmpmeta"];

/** Icon files hold whole PNGs, so those are walked too. */
function checkOther(bytes) {
  if (METADATA_MARKS.some((mark) => bytes.includes(mark, 0, "latin1"))) return "embedded-metadata";
  for (let at = bytes.indexOf(PNG); at !== -1; at = bytes.indexOf(PNG, at + 1)) {
    const { problem } = walkPng(bytes, at);
    if (problem) return problem;
  }
  return undefined;
}

const CHECKS = { ".png": checkPng, ".jpg": checkJpeg, ".jpeg": checkJpeg, ".webp": checkWebp, ".ttf": checkTtf };

/** The text of a file, or undefined when it isn't UTF-8 text. */
function textOf(bytes) {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Everything wrong with one file, as `{ line, rule }`. A finding about the whole file has no line. */
export function scanFile(path, bytes, denylist = []) {
  const found = scanText(path, { denylist }).map(({ rule }) => ({ rule: `path ${rule}` }));
  if (isForbiddenPath(path)) return [...found, { rule: "forbidden-file" }];
  if (bytes.length > MAX_BYTES) return [...found, { rule: "too-big" }];
  const extension = extname(path).toLowerCase();
  if (BINARY.has(extension)) {
    const rule = (CHECKS[extension] ?? checkOther)(bytes);
    return rule ? [...found, { rule }] : found;
  }
  const text = textOf(bytes);
  return text === undefined ? [...found, { rule: "binary-file" }] : [...found, ...scanText(text, { path, denylist })];
}

// ---------------------------------------------------------------------------------------------
// Commits
// ---------------------------------------------------------------------------------------------

/** Addresses that give nobody away. Dependabot signs its commits with GitHub's support address. */
const HIDDEN_EMAIL = /^(?:(\d+\+)?[A-Za-z0-9-]+(\[bot\])?@users\.noreply\.github\.com|(?:noreply|support)@github\.com)$/;

const PUBLIC_EMAIL = /^([^\s@<>]+)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+))$/;
/** Endings that no public address has. Git makes them up from the machine's name when nobody set an address. */
const PRIVATE_HOST = /(?:^|\.)(?:ts\.net|local|localhost|localdomain|internal|intranet|private|lan|home|corp|arpa)$/;
/** Accounts that programs run under. */
const MACHINE_USER = /^(?:agents?|root)$/;
/** A computer's own name in front of a domain, such as a laptop on a provider's network. */
const MACHINE_HOST = /^(?:[a-z0-9-]+-)?(?:nuc\d*|mini|mbp|macbook|imac|desktop|laptop|ip-\d+)(?:-[a-z0-9-]+)?\.[^.]+\./;

/** Whether an address may be in a commit. The relaxed way asks only that it is one a person can have in public. */
function isAllowedEmail(email, isStrict) {
  if (HIDDEN_EMAIL.test(email)) return true;
  const [, user, host] = PUBLIC_EMAIL.exec(email.toLowerCase()) ?? [];
  if (isStrict || !host) return false;
  if (PRIVATE_HOST.test(host) || MACHINE_USER.test(user) || MACHINE_HOST.test(host)) return false;
  // The other rules know more private hosts. `email` would stop every address.
  return scanText(email.toLowerCase()).every(({ rule }) => rule === "email");
}

const TRAILER = /^[ \t]*([a-z][a-z-]*-by|cc)[ \t]*:(.*)$/i;
const NEEDS_EMAIL = /^(?:co-authored-by|signed-off-by)$/i;

/** Trailers that credit somebody with the work, and the coding agents that may not be credited. */
const CREDIT = /^(?:(?:co-)?(?:authored|developed)|signed-off|assisted|generated|created|written|reviewed)-by$/i;
const AI_AGENT = /(?<![a-z])(?:claude(?:code)?|anthropic|codex|openai|copilot|cursor(?:agent)?|gemini|antigravity)(?![a-z])/i;

/** The addresses in a trailer's value: what is in the brackets, and anything else that has a name and an @. */
function emailsIn(key, value) {
  const emails = [...value.matchAll(/<([^<>]*)>|([^\s<>,;()"]+@[^\s<>,;()"]*)/g)].map(([, inside, bare]) => (inside ?? bare).trim());
  return emails.length === 0 && NEEDS_EMAIL.test(key) ? [value.trim()] : emails;
}

/**
 * Everything a commit or a tag says about people that it shouldn't. `people` is `[role, name, email]` each.
 * `isStrict` takes only addresses that GitHub hides. The private list applies either way.
 */
export function scanCommit({ people, message }, { denylist = [], isStrict = true } = {}) {
  const rules = new Set();
  const address = (role, email) => {
    if (!isAllowedEmail(email, isStrict)) rules.add(`${role}-email`);
    // The line above already said whether it may be here at all, so only the private list is left.
    for (const { rule } of scanText(email, { denylist })) if (rule.startsWith("private-term")) rules.add(rule);
  };
  for (const [role, name, email] of people) {
    address(role, email);
    if (AI_AGENT.test(`${name} <${email}>`)) rules.add("aiAttribution");
    for (const { rule } of scanText(name, { denylist })) rules.add(rule);
  }
  const trailers = new Set();
  for (const [index, line] of message.split("\n").entries()) {
    const [, key, value] = TRAILER.exec(line.trimEnd()) ?? [];
    if (!key) continue;
    trailers.add(index + 1);
    if (CREDIT.test(key) && AI_AGENT.test(value)) rules.add("aiAttribution");
    for (const email of emailsIn(key, value)) address("trailer", email);
  }
  // An address in a trailer has been judged. Anywhere else in the message it is as unwelcome as in a file.
  for (const { line, rule } of scanText(message, { denylist })) if (rule !== "email" || !trailers.has(line)) rules.add(rule);
  return [...rules];
}

// ---------------------------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------------------------

function git(args, { input, cwd } = {}) {
  const { status, stdout, error } = spawnSync("git", args, { input, cwd, maxBuffer: 2 ** 30, stdio: ["pipe", "pipe", "ignore"] });
  if (error || status !== 0) throw new Misuse(`git ${args[0]} failed (${error?.code ?? status}).`);
  return stdout;
}

const fields = (output) => output.toString("utf8").split("\0").slice(0, -1);
const shas = (output) => output.toString("utf8").split("\n").filter(Boolean);

/** The files a commit has, as `{ mode, oid, path }`. */
const filesAt = (commit, cwd) =>
  fields(git(["ls-tree", "-r", "-z", "--full-tree", commit], { cwd })).map((row) => {
    const [, mode, oid, path] = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]*)$/.exec(row);
    return { mode, oid, path };
  });

/** The files that some commits added or changed, against each of their parents. */
function filesIn(commits, cwd) {
  if (commits.length === 0) return [];
  const rows = fields(git(["diff-tree", "--stdin", "--no-commit-id", "--root", "-m", "-r", "-z", "--no-renames"], { cwd, input: `${commits.join("\n")}\n` }));
  const files = [];
  for (let at = 0; at + 1 < rows.length; at += 2) {
    const [, mode, , oid] = rows[at].split(" ");
    if (!ZERO.test(oid)) files.push({ mode, oid, path: rows[at + 1] });
  }
  return files;
}

/** What blobs hold, by id. One that is too big stays unread and gives only its size. */
function* readBlobs(oids, cwd) {
  const sizes = shas(git(["cat-file", "--batch-check=%(objectname) %(objectsize)"], { cwd, input: `${oids.join("\n")}\n` })).map((row) => row.split(" "));
  const small = [];
  for (const [oid, size] of sizes) {
    if (!/^\d+$/.test(size)) throw new Misuse(`Git doesn't have the blob ${oid}.`);
    if (Number(size) > MAX_BYTES) yield [oid, { length: Number(size) }];
    else small.push(oid);
  }
  for (let at = 0; at < small.length; at += 100) {
    const output = git(["cat-file", "--batch"], { cwd, input: `${small.slice(at, at + 100).join("\n")}\n` });
    for (let from = 0; from < output.length; ) {
      const head = output.indexOf(10, from);
      const [oid, , size] = output.toString("latin1", from, head).split(" ");
      yield [oid, output.subarray(head + 1, head + 1 + Number(size))];
      from = head + 1 + Number(size) + 1;
    }
  }
}

/** Collects findings and prints them without ever repeating what was found. */
class Report {
  lines = new Set();
  files = 0;
  commits = 0;

  constructor({ denylist, cwd, isStrict }) {
    this.denylist = denylist;
    this.cwd = cwd;
    this.isStrict = isStrict;
  }

  /** A path as it may be printed. Its name can be the private part. */
  show(path, oid) {
    const isPrivate = this.denylist.some(({ pattern }) => path.search(pattern) !== -1);
    return isPrivate ? `<hidden name${oid ? `, blob ${oid}` : ""}>` : JSON.stringify(path).slice(1, -1);
  }

  file(path, bytes, oid) {
    this.files += 1;
    for (const { line, rule } of scanFile(path, bytes, this.denylist)) this.lines.add(`${this.show(path, oid)}${line ? `:${line}` : ""} ${rule}`);
  }

  submodule(path) {
    this.lines.add(`${this.show(path)} submodule`);
  }

  blobs(all) {
    const paths = new Map();
    for (const { mode, oid, path } of all) {
      if (mode === "160000") this.submodule(path);
      else paths.set(oid, (paths.get(oid) ?? new Set()).add(path));
    }
    if (paths.size === 0) return;
    for (const [oid, bytes] of readBlobs([...paths.keys()], this.cwd)) for (const path of paths.get(oid)) this.file(path, bytes, oid);
  }

  history(commits) {
    // Without any input Git would show HEAD.
    if (commits.length === 0) return;
    const parts = fields(git(["log", "--no-walk=unsorted", "--stdin", "-z", "--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B"], { cwd: this.cwd, input: `${commits.join("\n")}\n` }));
    for (let at = 0; at < parts.length; at += 6) {
      const [sha, author, authorEmail, committer, committerEmail, message] = parts.slice(at, at + 6);
      this.commits += 1;
      this.metadata(sha, { people: [["author", author, authorEmail], ["committer", committer, committerEmail]], message });
    }
    this.blobs(filesIn(commits, this.cwd));
  }

  metadata(sha, said) {
    for (const rule of scanCommit(said, this)) this.lines.add(`${sha} commit-metadata ${rule}`);
  }

  print() {
    if (this.lines.size === 0) {
      const commits = this.commits ? ` and ${this.commits} commits` : "";
      console.log(`Public hygiene: ${this.files} files${commits}, nothing private.`);
      return 0;
    }
    for (const line of this.lines) console.error(line);
    console.error(`Public hygiene: ${this.lines.size} problems. CONTRIBUTING.md says what each rule is for.`);
    return 1;
  }
}

function workingTree(report) {
  const root = git(["rev-parse", "--show-toplevel"], { cwd: report.cwd }).toString("utf8").replace(/\r?\n$/, "");
  const paths = new Set(fields(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root })));
  for (const path of paths) {
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat) continue; // Deleted, and not committed yet.
    if (stat.isDirectory()) report.submodule(path);
    else if (stat.isSymbolicLink()) report.file(path, Buffer.from(readlinkSync(full)));
    else report.file(path, stat.size > MAX_BYTES ? { length: stat.size } : readFileSync(full));
  }
}

function range(report, spec) {
  if (spec.startsWith("-")) throw new Misuse("--range takes A..B, or one commit for all of its history.");
  report.history(shas(git(["rev-list", spec, "--"], { cwd: report.cwd })));
}

/** With `git commit --verbose` everything from this line on is a diff that Git leaves out. */
const SCISSORS = /^\S+ -{24} >8 -{24}$/m;

/** Git's own comments in the file say who commits and which files changed, and are never committed. */
function commitMessage(report, path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Misuse(`The commit message can't be read (${error.code}).`);
  }
  const message = git(["stripspace", "--strip-comments"], { cwd: report.cwd, input: text.split(SCISSORS, 1)[0] }).toString("utf8");
  report.commits += 1;
  report.metadata("message", { people: [], message });
}

const typeOf = (oid, cwd) => git(["cat-file", "-t", oid], { cwd }).toString("utf8").trim();

/** An annotated tag has a person and words of its own. Returns what it points at. */
function openTag(report, oid) {
  let at = oid;
  while (typeOf(at, report.cwd) === "tag") {
    const text = git(["cat-file", "tag", at], { cwd: report.cwd }).toString("utf8");
    const [head] = text.split("\n\n", 1);
    const [, name, email] = /^tagger (.*?) ?<(.*?)>/m.exec(head) ?? [];
    report.metadata(at, { people: email === undefined ? [] : [["tagger", name, email]], message: text.slice(head.length) });
    at = /^object ([0-9a-f]+)$/m.exec(head)[1];
  }
  return at;
}

/** Git gives `<local ref> <local id> <remote ref> <remote id>` for each branch or tag. */
function prePush(report, input) {
  for (const row of input.split("\n").filter(Boolean)) {
    const [, local, remoteRef, remoteId] = row.split(" ");
    if (!/^[0-9a-f]+$/.test(remoteId ?? "")) throw new Misuse("That is not what Git gives a pre-push hook.");
    if (ZERO.test(local)) continue; // Deleting a branch sends nothing.
    for (const { rule } of scanText(remoteRef, { denylist: report.denylist })) report.lines.add(`${local} ref-name ${rule}`);
    const tip = openTag(report, local);
    if (typeOf(tip, report.cwd) !== "commit") throw new Misuse("Only commits and tags of commits can be checked.");
    // What the remote doesn't have. For a new branch, or a remote commit that isn't here, that is all of
    // its history. The remote-tracking branches could say less, but they may still be those of an older,
    // private remote with the same name.
    const isKnown = !ZERO.test(remoteId) && spawnSync("git", ["cat-file", "-e", `${remoteId}^{commit}`], { cwd: report.cwd, stdio: "ignore" }).status === 0;
    report.history(shas(git(["rev-list", tip, ...(isKnown ? [`^${remoteId}`] : [])], { cwd: report.cwd })));
    if (!isKnown) report.blobs(filesAt(tip, report.cwd));
  }
}

function main(args, env) {
  const [mode, value, ...more] = args;
  const isAsked = more.length === 1 && more[0] === "--strict-commit-email";
  const expected = { "--working-tree": 1, "--tree": 1, "--range": isAsked ? 3 : 2, "--pre-push": 1, "--commit-msg": 2 }[mode];
  if (args.length !== expected) {
    throw new Misuse("Use --working-tree, --tree, --range A..B [--strict-commit-email], --pre-push or --commit-msg FILE.");
  }
  const cwd = process.cwd();
  const report = new Report({ denylist: loadDenylist(env), cwd, isStrict: isAsked || mode === "--pre-push" });
  if (mode === "--working-tree") workingTree(report);
  else if (mode === "--tree") report.blobs(filesAt("HEAD", cwd));
  else if (mode === "--range") range(report, value);
  else if (mode === "--commit-msg") commitMessage(report, value);
  else prePush(report, readFileSync(0, "utf8"));
  return report.print();
}

// Real paths on both sides. Through a symlink they would differ, and a check that never ran would look clean.
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2), process.env);
  } catch (error) {
    if (!(error instanceof Misuse)) throw error;
    console.error(`Public hygiene: ${error.message}`);
    process.exitCode = 2;
  }
}
