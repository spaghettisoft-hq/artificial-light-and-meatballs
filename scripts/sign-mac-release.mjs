#!/usr/bin/env node
// Signs and notarizes the Mac app of a Stable, Beta or Nightly draft on this Mac, and publishes it when told to.
//
//   node scripts/sign-mac-release.mjs <tag> | --latest-draft [--dry-run | --publish]
//        [--identity <name or SHA-1>] [--allow-any-identity] [--notary-profile <name>] [--repo <owner/name>]
//
// The release workflow leaves a draft, because GitHub never lets anybody change a release that is out, and no certificate
// of Apple's is ever on GitHub. This takes every file of the draft and checks it, signs the app, asks Apple to notarize it,
// and puts back what changed: the `.dmg`, the update for Macs, `latest.json` and `SHA256SUMS`. With `--dry-run` it stops
// before that. Without `--publish` the draft stays one, to be looked at.
//
// A tag is like v1.2.3, v1.2.3-beta.4 or v1.2.3-nightly.20261225.42. `--latest-draft` takes the only draft there is, and
// chooses none when there are more.
//
// It refuses a draft that doesn't say which commit of main it was built from, a stable one that isn't newer than what Stable
// has, and a nightly one that isn't newer than what Nightly has or whose commit didn't pass CI. It asks at the start, before
// the upload and right before it publishes.
//
// It needs `gh`, a "Developer ID Application" certificate in the keychain, and once before the first time:
//
//   xcrun notarytool store-credentials alm-notary
//
// `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are the updater's, as in the release workflow. No
// program that this starts gets to see them.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkFeed } from "../apps/desktop/scripts/check-update.mjs";
import { publishFeed } from "./nightly-feed.mjs";
import { isNewer } from "./set-version.mjs";
import { keyFromEnvironment, publicKeyOf, signArchive } from "./sign-update.mjs";

const REPO = "spaghettisoft-hq/artificial-light-and-meatballs";
const COMPANY = "Spaghettisoft";
const PRODUCT = "Artificial Light and Meatballs";
const APP = `${PRODUCT}.app`;
const PROGRAM = join("Contents", "MacOS", "alm");
const SUMS = "SHA256SUMS";
/** How the paragraph begins that the workflow puts into the notes of an app that isn't notarized. */
const WARNING = "**macOS will refuse the app at first,**";
const USAGE = "Usage: node scripts/sign-mac-release.mjs <tag> | --latest-draft [--dry-run | --publish] [--identity <name or SHA-1>] [--allow-any-identity] [--notary-profile <name>] [--repo <owner/name>]";

const CHANNELS = {
  stable: /^v(\d+\.\d+\.\d+)$/,
  beta: /^v(\d+\.\d+\.\d+-beta\.\d+)$/,
  nightly: /^v(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)$/,
};

export function parseTag(tag) {
  for (const [channel, pattern] of Object.entries(CHANNELS)) {
    const version = pattern.exec(tag ?? "")?.[1];
    if (version) return { tag, version, channel };
  }
  throw new Error(`${JSON.stringify(tag)} is no tag like v1.2.3, v1.2.3-beta.4 or v1.2.3-nightly.20261225.42.`);
}

/** Every file of a release, in the order of `sha256sum -- *`. A nightly build has no package for Arch Linux. */
export function filesOf(version) {
  const own = ["linux_x86_64.AppImage", "linux_x86_64.deb", "macos_aarch64.app.tar.gz", "macos_aarch64.dmg", "windows_x86_64-setup.exe"];
  if (parseTag(`v${version}`).channel !== "nightly") own.push("aur.tar.gz");
  return [SUMS, ...own.map((ending) => `alm_${version}_${ending}`), "latest.json"].sort();
}

/** The certificate to sign with, from what `security find-identity -v -p codesigning` says. */
export function chooseIdentity(listed, { identity, allowAny = false } = {}) {
  const all = [...listed.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "(Developer ID Application: [^"]+)"/gm)].map(([, hash, name]) => ({ hash, name }));
  const known = all.filter(({ hash }, index) => all.findIndex((one) => one.hash === hash) === index);
  const asked = identity === undefined ? known : known.filter(({ hash, name }) => name === identity || hash === identity.toUpperCase());
  const ours = allowAny ? asked : asked.filter(({ name }) => name.toLowerCase().includes(COMPANY.toLowerCase()));
  if (ours.length === 1) return ours[0];
  const names = (some) => some.map(({ hash, name }) => `\n  ${hash} ${name}`).join("");
  if (ours.length > 1) throw new Error(`There is more than one certificate, so --identity has to name one by its SHA-1:${names(ours)}`);
  if (asked.length > 0) throw new Error(`This certificate is not ${COMPANY}'s. --allow-any-identity takes it all the same:${names(asked)}`);
  throw new Error(identity === undefined ? 'The keychain has no valid "Developer ID Application" certificate.' : `The keychain has no valid "Developer ID Application" certificate for --identity ${JSON.stringify(identity)}.`);
}

/** The notes without the paragraph that says macOS will refuse the app. Everything else stays. */
export function withoutMacWarning(notes) {
  return notes.replaceAll("\r\n", "\n").split(/\n\n+/).filter((paragraph) => !paragraph.startsWith(WARNING)).join("\n\n");
}

/** The feed with another signature for the Mac, and nothing else changed. */
export function withMacSignature(feed, signature) {
  const mac = feed.platforms["darwin-aarch64"];
  return { ...feed, platforms: { ...feed.platforms, "darwin-aarch64": { ...mac, signature } } };
}

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Throws unless the folder has the files of this version and nothing else, each as `SHA256SUMS` says. */
export function checkSums(folder, version) {
  const files = filesOf(version);
  const there = readdirSync(folder).sort();
  if (there.join("\n") !== files.join("\n")) throw new Error(`The release has not the ${files.length} files it should have, but ${there.join(", ") || "none"}.`);
  const lines = readFileSync(join(folder, SUMS), "utf8").split("\n");
  if (lines.pop() !== "") throw new Error(`${SUMS} is cut off.`);
  const sums = lines.map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line) ?? [line]).map(([, sum, name]) => ({ sum, name }));
  const listed = sums.map(({ name }) => name).sort();
  if (listed.join("\n") !== files.filter((name) => name !== SUMS).join("\n")) throw new Error(`${SUMS} does not list every file once.`);
  for (const { sum, name } of sums) if (sha256(join(folder, name)) !== sum) throw new Error(`${name} is not the file that ${SUMS} lists.`);
}

/** As `sha256sum -- *` writes it. */
export function writeSums(folder, version) {
  const lines = filesOf(version).filter((name) => name !== SUMS).map((name) => `${sha256(join(folder, name))}  ${name}\n`);
  writeFileSync(join(folder, SUMS), lines.join(""));
  checkSums(folder, version);
}

/** A program or library of a Mac, by its first 8 bytes. A Java class begins like one for several chips, but with a higher number. */
export function isMachO(start) {
  if (start.length < 8) return false;
  const magic = start.readUInt32BE(0);
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic) || ([0xcafebabe, 0xcafebabf].includes(magic) && start.readUInt32BE(4) < 40);
}

/** Folders that Apple's tools sign as a whole. */
const BUNDLE = /\.(?:framework|xpc|appex|app|plugin|bundle)$/i;

function startOf(path) {
  const [file, start] = [openSync(path, "r"), Buffer.alloc(8)];
  try {
    return start.subarray(0, readSync(file, start, 0, 8, 0));
  } finally {
    closeSync(file);
  }
}

/** Throws unless a link leads to something that is in the app, wherever somebody puts the app. */
function checkLink(path, app) {
  const target = readlinkSync(path);
  let real;
  try {
    real = realpathSync.native(path);
  } catch (error) {
    throw new Error(`The app has a link that leads nowhere: ${relative(app, path)} to ${target}`, { cause: error });
  }
  if (isAbsolute(target) || !real.startsWith(realpathSync.native(app) + sep)) throw new Error(`The app has a link that leads out of it: ${relative(app, path)} to ${target}`);
}

/**
 * Whatever in the app needs a signature, in the order to sign it, because each one seals what is inside of it. First come all
 * programs and libraries, then all bundles, the deeper ones before the others, and then the app's own program and the app.
 * It looks everywhere, and follows no link: what one leads to is in the app by itself, or this throws.
 */
export function signingOrder(app) {
  const own = join(app, PROGRAM);
  const [programs, bundles] = [[], []];
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const kind = lstatSync(path);
      if (kind.isSymbolicLink()) checkLink(path, app);
      else if (kind.isDirectory()) {
        if (BUNDLE.test(name)) bundles.push(path);
        walk(path);
      } else if (kind.isFile() && isMachO(startOf(path))) programs.push(path);
    }
  };
  if (!lstatSync(app).isDirectory()) throw new Error(`${APP} is no folder.`);
  walk(app);
  if (!programs.includes(own)) throw new Error(`The app has no program at ${PROGRAM}.`);
  const depth = (path) => path.split(sep).length;
  // To sign a bundle's program is to sign the bundle, so it waits for the others beside it.
  const isMain = (path) => Number(basename(dirname(path)) === "MacOS");
  const sorted = (paths) => paths.sort((one, other) => depth(other) - depth(one) || isMain(one) - isMain(other) || (one < other ? -1 : 1));
  return [...sorted(programs.filter((path) => path !== own)), ...sorted(bundles), own, app];
}

/** Runs a program and returns what it says. macOS has its own of these, whatever else is installed. */
function runProgram(program, args, env) {
  const place = program === "gh" ? program : `${program === "spctl" ? "/usr/sbin" : "/usr/bin"}/${program}`;
  return execFileSync(place, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 2 ** 26, env: { ...process.env, ...env } });
}

/**
 * What GitHub said, from the output of `gh api --include`: the JSON, or null when it has no such thing. Only the status of
 * the answer itself counts, because an answer to anything else that went wrong may have a 404 in its text. Throws for every
 * other status, when there is none, and for a good one without an object or a list, so null always means a 404.
 */
export function readAnswer(output) {
  let rest = output;
  for (;;) {
    const status = Number(/^HTTP\/\d(?:\.\d)? (\d{3})\b/.exec(rest)?.[1]);
    if (!status) throw new Error("There is no answer from GitHub.");
    const end = /\r?\n\r?\n/.exec(rest);
    const body = end ? rest.slice(end.index + end[0].length) : "";
    // Another answer follows one that leads elsewhere. After any other, whatever comes is its text.
    if ((status < 200 || (status >= 300 && status < 400)) && body.startsWith("HTTP/")) {
      rest = body;
      continue;
    }
    if (status === 404) return null;
    if (status < 200 || status >= 300) throw new Error(`GitHub answered with HTTP ${status}.`);
    const parsed = JSON.parse(body);
    if (parsed === null || typeof parsed !== "object") throw new Error(`GitHub answered with HTTP ${status}, but with no object or list: ${body.trim()}`);
    return parsed;
  }
}

/** Asks GitHub for something that may not be there. Then it is null. */
export function askGitHub(path, run) {
  let output;
  try {
    output = run("gh", ["api", "--include", path]);
  } catch (error) {
    // `gh` fails for a 404 too, and its output still has the whole answer.
    let answer;
    try {
      answer = readAnswer(String(error.stdout ?? ""));
    } catch (why) {
      throw new Error(`${path}: ${why.message} ${error.message}`, { cause: error });
    }
    if (answer === null) return null;
    throw error;
  }
  return readAnswer(output);
}

const SHA = /^[0-9a-f]{40}$/;
/** How the last run of ci-merge-gate on a commit ended. The release workflow asks the very same. */
export const LAST_GATE = '[.check_runs[] | select(.app.slug == "github-actions")] | sort_by(.started_at) | last | .conclusion';

/** The commits that a draft and its notes name. GitHub has the name of a branch in the draft, unless somebody gave it a commit. */
function commitsIn({ targetCommitish, body }) {
  const full = (all) => all.map((one) => one.toLowerCase()).filter((one) => SHA.test(one));
  return { target: full([targetCommitish ?? ""]), links: full([...(body ?? "").matchAll(/\/commit\/([0-9a-f]+)/gi)].map(([, sha]) => sha)) };
}

/** Throws unless the draft or its notes say which commit was built, and all that they say is `commit`. A tag can move after the build. */
export function checkProvenance(draft, commit) {
  const { target, links } = commitsIn(draft);
  const built = [...target, ...links];
  if (built.length === 0) throw new Error("Neither the draft nor its notes say which commit was built.");
  if (built.some((one) => one !== commit)) throw new Error(`The tag is another commit than the one that was built, or the notes link to some other one: ${built.join(", ")}`);
}

/** The commit of a nightly draft. It has no tag before it is out, so both the draft and its notes have to name the same one. */
export function nightlyCommit(draft) {
  const { target, links } = commitsIn(draft);
  if (target.length === 0 || links.length === 0) throw new Error("A nightly draft and its notes both have to say which commit was built.");
  if (links.some((one) => one !== target[0])) throw new Error(`The draft is for another commit than the one that its notes link to: ${[...target, ...links].join(", ")}`);
  return target[0];
}

/** Throws when Stable would go back, or stay where it is. `latest` is the version that copies on Stable get now, or null. */
export function checkNewest({ version, channel }, latest) {
  if (channel !== "stable" || latest === null || isNewer(version, latest)) return;
  throw new Error(`Stable has ${latest} already, and never goes back to ${version}.`);
}

/**
 * Throws when Nightly would go back, or leave the history it follows. `there` is the version and commit that copies on
 * Nightly get now, or null. `compare` says how this commit stands to that one, as GitHub does.
 */
export function checkNewestNightly({ version, commit }, there, compare) {
  if (there === null) return;
  if (!isNewer(version, there.version)) throw new Error(`Nightly has ${there.version} already, and never goes back to ${version}.`);
  if (commit === there.commit) return;
  const status = compare();
  if (status === "behind") throw new Error(`Nightly has a newer commit already: ${there.commit}`);
  if (status === "diverged") throw new Error(`Nightly has a commit that this one doesn't come after: ${there.commit}`);
  if (status !== "ahead" && status !== "identical") throw new Error(`GitHub can't compare this with what Nightly has: ${JSON.stringify(status)}`);
}

/** The tag of the only draft of a release. With more of them, somebody has to say which one. */
export function onlyDraft({ repo, run }) {
  const tags = run("gh", ["api", "--paginate", `repos/${repo}/releases?per_page=100`, "--jq", ".[] | select(.draft == true) | .tag_name"]).split("\n");
  const drafts = tags.filter((tag) => Object.values(CHANNELS).some((pattern) => pattern.test(tag)));
  if (drafts.length === 0) throw new Error("There is no draft of a release to sign.");
  if (drafts.length > 1) throw new Error(`There is more than one draft, so give the tag of the one you mean:${drafts.map((tag) => `\n  ${tag}`).join("")}`);
  return drafts[0];
}

/** The version of the release that GitHub calls the latest, or null before the first one. */
function latestStable({ repo, run }) {
  const latest = askGitHub(`repos/${repo}/releases/latest`, run);
  return latest && parseTag(latest.tag_name).version;
}

/** What copies on Nightly get now, or null before the first release. Both files are from one commit of `feeds`. */
function latestNightly({ repo, run }) {
  const branch = askGitHub(`repos/${repo}/branches/feeds`, run);
  if (branch === null) return null;
  const read = (name) => {
    const file = askGitHub(`repos/${repo}/contents/${name}?ref=${branch.commit.sha}`, run);
    if (file?.encoding !== "base64") throw new Error(`The branch feeds has no ${name}.`);
    return Buffer.from(file.content, "base64").toString();
  };
  const { version } = JSON.parse(read("nightly.json"));
  const commit = read("nightly-commit.txt").trim();
  if (!SHA.test(commit)) throw new Error("The branch feeds doesn't say which commit Nightly has.");
  return { version, commit };
}

function commitOfTag({ tag, repo, run }) {
  const commit = run("gh", ["api", `repos/${repo}/commits/${tag}`, "--jq", ".sha"]).trim();
  if (!SHA.test(commit)) throw new Error(`GitHub knows no commit for ${tag}.`);
  return commit;
}

/** The draft of this tag and its commit. Throws when it is out already, isn't what was built, or would take a channel back. */
function readDraft({ tag, repo, run }) {
  const wanted = parseTag(tag);
  const { version, channel } = wanted;
  const ask = (path, filter) => run("gh", ["api", `repos/${repo}/${path}`, "--jq", filter]).trim();
  const release = JSON.parse(run("gh", ["release", "view", tag, "--repo", repo, "--json", "isDraft,isPrerelease,body,targetCommitish,url"]));
  if (release.isDraft !== true) throw new Error(`${tag} is out already, and a release that is out never changes.`);
  // Copies on Stable get whatever is no prerelease.
  if (release.isPrerelease !== (channel !== "stable")) throw new Error(`The draft of ${tag} is ${release.isPrerelease ? "a" : "no"} prerelease, and that is wrong for ${channel}.`);

  let commit;
  if (channel === "nightly") {
    commit = nightlyCommit(release);
    // GitHub makes the tag when the release comes out, and would take one that is there already as it is.
    const tagged = JSON.parse(ask(`git/matching-refs/tags/${tag}`, ".")).filter(({ ref }) => ref === `refs/tags/${tag}`);
    if (tagged.some(({ object }) => object.sha !== commit)) throw new Error(`${tag} is another commit already.`);
  } else {
    commit = commitOfTag({ tag, repo, run });
    checkProvenance(release, commit);
  }
  const compare = (one, other) => ask(`compare/${one}...${other}`, ".status");
  if (!["ahead", "identical"].includes(compare(commit, "main"))) throw new Error(`${tag} is not on main.`);

  if (channel === "nightly") {
    if (ask(`commits/${commit}/check-runs?check_name=ci-merge-gate&per_page=100`, LAST_GATE) !== "success") throw new Error(`ci-merge-gate has not passed on ${commit}.`);
    const there = latestNightly({ repo, run });
    checkNewestNightly({ version, commit }, there, () => compare(there.commit, commit));
  }
  if (channel === "stable") checkNewest(wanted, latestStable({ repo, run }));
  return { ...release, commit };
}

function notarize(file, { profile, run }) {
  const { id, status } = JSON.parse(run("xcrun", ["notarytool", "submit", file, "--keychain-profile", profile, "--wait", "--output-format", "json"]));
  if (status !== "Accepted") throw new Error(`Apple says ${status}. \`xcrun notarytool log ${id} --keychain-profile ${profile}\` has the reasons.`);
}

function staple(path, { run }) {
  run("xcrun", ["stapler", "staple", path]);
  run("xcrun", ["stapler", "validate", path]);
}

function signApp(app, context) {
  const { hash, run, work } = context;
  const order = signingOrder(app);
  const entitlements = () => run("codesign", ["--display", "--entitlements", "-", "--xml", app]);
  const before = entitlements();
  // The microphone, and what the Node of the worker needs, are in the signatures that are there.
  const sign = (path) => run("codesign", ["--force", "--timestamp", "--options", "runtime", "--preserve-metadata=entitlements", "--sign", hash, path]);
  for (const path of order) sign(path);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  if (entitlements() !== before) throw new Error("The app lost its entitlements, so it could not use the microphone.");
  const zip = join(work, "app.zip");
  run("ditto", ["-c", "-k", "--keepParent", app, zip]);
  notarize(zip, context);
  staple(app, context);
  run("spctl", ["--assess", "--type", "execute", "--verbose=4", app]);
}

function makeDmg(app, dmg, context) {
  const { hash, run, work } = context;
  const stage = join(work, "dmg");
  mkdirSync(stage);
  run("ditto", [app, join(stage, APP)]);
  symlinkSync("/Applications", join(stage, "Applications"));
  run("hdiutil", ["create", "-volname", PRODUCT, "-srcfolder", stage, "-ov", "-format", "UDZO", dmg]);
  run("codesign", ["--force", "--timestamp", "--sign", hash, dmg]);
  notarize(dmg, context);
  staple(dmg, context);
}

/** Git asks `gh` who this is, and nobody else, so no token is in a file. A Mac's own Git may sign commits by hand. */
const GIT = [["credential.https://github.com.helper", ""], ["credential.https://github.com.helper", "!gh auth git-credential"], ["commit.gpgsign", "false"]];

function tellNightly(feed, commit, repo) {
  const added = { GIT_CONFIG_COUNT: String(GIT.length), ...Object.fromEntries(GIT.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])) };
  Object.assign(process.env, added);
  try {
    return publishFeed({ feed, commit, remote: `https://github.com/${repo}.git` });
  } finally {
    for (const name of Object.keys(added)) delete process.env[name];
  }
}

/** What is left to do by hand once a release is out. */
const feedByHand = ({ tag, repo, commit }) => [
  `  [ "$(gh api repos/${repo}/commits/${tag} --jq .sha)" = ${commit} ] &&`,
  `  gh release download ${tag} --repo ${repo} --pattern latest.json --output "$TMPDIR/latest.json" --clobber &&`,
  `  node scripts/nightly-feed.mjs "$TMPDIR/latest.json" ${commit} https://github.com/${repo}.git`,
].join("\n");

/** All of it. `key` is the updater's. `run`, `tell` and `say` are for a test. */
export function signRelease({ tag: wanted, isLatestDraft = false, key, pubkey: expected, identity, allowAny, profile = "alm-notary", repo = REPO, isDry = false, isPublishing = false, run = runProgram, tell = tellNightly, say = console.log }) {
  const pubkey = publicKeyOf(key);
  const bytesOf = (one) => Buffer.from(Buffer.from(one.trim(), "base64").toString().split("\n")[1] ?? "", "base64");
  if (expected && !bytesOf(expected).equals(bytesOf(pubkey))) throw new Error("TAURI_SIGNING_PRIVATE_KEY is not the key that ALM_UPDATER_PUBKEY belongs to.");
  const { hash, name } = chooseIdentity(run("security", ["find-identity", "-v", "-p", "codesigning"]), { identity, allowAny });
  const { tag, version, channel } = parseTag(isLatestDraft ? onlyDraft({ repo, run }) : wanted);
  const { commit } = readDraft({ tag, repo, run });
  say(`Signing ${tag} at ${commit.slice(0, 7)} as ${name}`);

  // Only this user can look into it.
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), "alm-sign-"));
  try {
    const [assets, unpacked] = [join(work, "assets"), join(work, "app")];
    for (const folder of [assets, unpacked]) mkdirSync(folder);
    const [archive, dmg, feed] = [`alm_${version}_macos_aarch64.app.tar.gz`, `alm_${version}_macos_aarch64.dmg`, "latest.json"].map((file) => join(assets, file));
    const check = () => checkFeed({ feed: JSON.parse(readFileSync(feed, "utf8")), version, pubkey, read: (file) => readFileSync(join(assets, file)) });
    const download = (folder) => run("gh", ["release", "download", tag, "--repo", repo, "--dir", folder]);

    download(assets);
    checkSums(assets, version);
    // It also shows that this key is the one the workflow signs with, before Apple gets to see anything.
    check();
    say("Every file of the draft is what the workflow made");

    run("tar", ["-xzf", archive, "-C", unpacked]);
    if (readdirSync(unpacked).join() !== APP) throw new Error(`The update for Macs has something else in it than ${APP}.`);
    const app = join(unpacked, APP);
    const chips = run("lipo", ["-archs", join(app, PROGRAM)]).trim();
    if (chips !== "arm64") throw new Error(`The app is for ${chips}, and not for arm64.`);

    const context = { hash, profile, run, work };
    signApp(app, context);
    say("The app is signed and notarized");
    rmSync(archive);
    run("tar", ["-czf", archive, "-C", unpacked, APP], { COPYFILE_DISABLE: "1" });
    rmSync(dmg);
    makeDmg(app, dmg, context);
    say("The .dmg is signed and notarized");

    const signature = signArchive({ archive: readFileSync(archive), name: `alm_${version}_macos_aarch64.app.tar.gz`, version, key });
    writeFileSync(feed, `${JSON.stringify(withMacSignature(JSON.parse(readFileSync(feed, "utf8")), signature), null, 2)}\n`);
    check();
    writeSums(assets, version);
    say(`Installed copies will take every update. The files:\n${readFileSync(join(assets, SUMS), "utf8")}`);
    if (isDry) return say("This was a dry run, so the draft on GitHub is what it was.");

    // Apple took its time, and somebody may have done something to the draft meanwhile, or published a newer one.
    const lookAgain = () => {
      const now = readDraft({ tag, repo, run });
      if (now.commit !== commit) throw new Error(`${tag} has moved to another commit meanwhile.`);
      return now;
    };
    const now = lookAgain();
    const notes = join(work, "notes.md");
    writeFileSync(notes, withoutMacWarning(now.body));
    run("gh", ["release", "upload", tag, "--repo", repo, "--clobber", dmg, archive, feed, join(assets, SUMS)]);
    run("gh", ["release", "edit", tag, "--repo", repo, "--notes-file", notes]);
    const again = join(work, "again");
    mkdirSync(again);
    download(again);
    checkSums(again, version);
    if (sha256(join(again, SUMS)) !== sha256(join(assets, SUMS))) throw new Error("The draft on GitHub has other files than the ones from here.");
    if (!isPublishing) {
      // No command to publish it by hand, because that one would look at nothing, however old the draft is by then.
      return say(`${tag} is signed, and still a draft: ${now.url}\n\nOnce it looks right, run this again with --publish. That signs it once more, makes sure that nobody has anything newer by then, publishes it and tells the copies on Nightly.`);
    }

    // The upload and the download took a while too. Nothing may come between this and the next line.
    lookAgain();
    run("gh", ["release", "edit", tag, "--repo", repo, "--draft=false", channel === "stable" ? "--latest" : "--prerelease"]);
    say(`${tag} is out`);
    let tagged;
    try {
      tagged = commitOfTag({ tag, repo, run });
      if (tagged === commit) say(tell(feed, commit, repo));
    } catch (error) {
      throw new Error(`${tag} is out, but copies on Nightly don't know of it yet: ${error.message}\nThis does what is left:\n\n${feedByHand({ tag, repo, commit })}`, { cause: error });
    }
    if (tagged !== commit) throw new Error(`${tag} is out, but its tag is ${tagged}, and not ${commit} that was built. Nobody has told the copies on Nightly.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      identity: { type: "string" },
      "allow-any-identity": { type: "boolean" },
      "notary-profile": { type: "string" },
      repo: { type: "string" },
      "dry-run": { type: "boolean" },
      publish: { type: "boolean" },
      "latest-draft": { type: "boolean" },
    },
  });
  if (positionals.length !== (values["latest-draft"] ? 0 : 1) || (values["dry-run"] && values.publish)) throw new Error(USAGE);
  if (values.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) throw new Error(USAGE);
  if (!values["latest-draft"]) parseTag(positionals[0]);
  if (process.platform !== "darwin") throw new Error("Only a Mac can sign for a Mac.");
  const key = keyFromEnvironment();
  for (const name of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) delete process.env[name];
  // Ctrl+C ends the program that runs, and that ends this one after it has cleaned up.
  process.on("SIGINT", () => {});
  signRelease({
    tag: positionals[0],
    isLatestDraft: values["latest-draft"],
    key,
    pubkey: process.env.ALM_UPDATER_PUBKEY,
    identity: values.identity,
    allowAny: values["allow-any-identity"],
    profile: values["notary-profile"],
    repo: values.repo,
    isDry: values["dry-run"],
    isPublishing: values.publish,
  });
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
