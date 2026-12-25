#!/usr/bin/env node
// Drives the real Mac app like a person: launch, type and quit, play, links, files, a server that can't
// start, and an update. Everything is a throwaway on this Mac, and nothing else has to run. It leaves no
// app installed and no link scheme behind.
//
//   npm --prefix apps/web run build && node apps/desktop/scripts/verify.mjs [--shots <folder>] [step ...]
//
// It shows a window for a few minutes. The Mac may be locked.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomFillSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs, promisify } from "node:util";
import { startSigningProxy } from "../../../scripts/signing-proxy.mjs";
import { hashOf, Studio } from "../../../scripts/studio-client.mjs";
import {
  answers, build, desktop, drive, FEED, filmsIn, forget, gone, KEPT, launch, NAME, running, session, sleep, squat, startFeed, until,
} from "./test-app.mjs";

const { values: options, positionals: only } = parseArgs({ options: { shots: { type: "string" } }, allowPositionals: true });
const repo = join(desktop, "../..");
const builds = join(repo, ".run/desktop-verify");
// The updater refuses to work through a symbolic link, and the temporary folder is behind one.
const work = realpathSync(mkdtempSync(join(tmpdir(), "alm-desktop-")));
const app = join(work, `${NAME}.app`);
if (options.shots) mkdirSync(options.shots, { recursive: true });

const data = join(filmsIn(), "data");
const database = join(data, "studio.db");
const sessionFile = join(data, "session.json");
const backups = join(data, "backups");

let origin, feed, film, older, newer;

/** Reads from the running app's server, as an agent does. */
async function read(path, home) {
  const { origin: at, agent } = session(home);
  const answer = await fetch(at + path, { headers: { authorization: `Bearer ${agent}` } });
  assert.ok(answer.ok, `${path}: ${answer.status}`);
  return answer.json();
}
const inFilm = async () => (await read(`/api/sync?scope=project&project=${film.id}`)).entities;
const port = () => readFileSync(join(data, "port"), "utf8");

function install(from) {
  rmSync(app, { recursive: true, force: true });
  execFileSync("/usr/bin/ditto", [from, app]);
}

async function open(...links) {
  await launch(app, links);
  return drive();
}

/** Opens the app on a room of the film and waits until it can be typed in. */
async function openFilm(room = "board") {
  const page = await open();
  // The window is empty until the server is up, and an empty page has a history too.
  await page.see(`location.origin === ${JSON.stringify(origin)} && (!!window.navigation || !!history.state || document.body.innerText.length > 100)`);
  await page.js(`history.pushState(null, "", "/p/${film.id}/${room}"); dispatchEvent(new PopStateEvent("popstate")); 0`);
  await page.see(USABLE);
  return page;
}

async function quit(page, how = { cmd: "q" }) {
  if (how === "dock") quitFromDock();
  else await page.ask(how).catch(() => {});
  await gone();
  page.close();
}

/** macOS asks an app to quit this way from the Dock and at log out. The app gets no say. */
function quitFromDock() {
  const script = `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${running()[0]}).terminate`;
  execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { stdio: "ignore" });
}

async function shoot(page, name) {
  if (options.shots) await page.ask({ shot: join(options.shots, `${name}.png`) });
}

/** The room is there and its text takes keys. */
const USABLE = `document.querySelectorAll(".room textarea").length > 3`;
const field = (beat) => `document.querySelector('[data-beat="${beat}"] textarea[aria-label="Line"]:not([readonly])')`;
const toEnd = (beat) => `(() => { const it = ${field(beat)}; it.focus(); it.setSelectionRange(it.value.length, it.value.length); return it.value; })()`;

/** Enough that the second of two downloads begins before the first is done. */
const LARGE = 400 * 1024 * 1024;
const GARBAGE = "This was a film once. ".repeat(1000);

const steps = {
  async "plays a film and its sound"() {
    const sound = join(work, "sound.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=440:duration=240", "-c:a", "aac", sound]);
    // Large enough that WebKit doesn't have all of it when the player jumps. So it asks for a range.
    const path = join(work, "film.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=240", "-f", "lavfi", "-i", "sine=440:duration=240",
      "-vf", "noise=alls=40:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "10M", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", path]);
    const page = await openFilm();
    const studio = await Studio.in(sessionFile);
    const keep = async (file, mime) => {
      const sha256 = await hashOf(file);
      await studio.upload(file, { sha256, bytes: statSync(file).size, name: basename(file), mime, rights: "cleared" });
      return sha256;
    };
    const [sha256, heard] = [await keep(path, "video/mp4"), await keep(sound, "audio/mp4")];
    // Without the cookie there is nothing to see, so a film that plays had it on every request.
    const bare = await fetch(`${origin}/media/${sha256}`, { headers: { range: "bytes=0-1" } });
    assert.equal(bare.status, 401);
    await page.js(`window.players = [["video", "${sha256}"], ["audio", "${heard}"]].map(([kind, file]) => {
      const player = Object.assign(document.createElement(kind), { src: "/media/" + file, muted: true, preload: "metadata" });
      player.onloadedmetadata = () => { player.currentTime = 200; player.play().catch((error) => (window.unplayed = String(error))); };
      document.body.append(player);
      return player;
    }); 0`);
    const seen = await page.see(`!window.unplayed && players.every((player) => player.currentTime > 201 && !player.paused) && players.map((player) => ({
      at: player.currentTime, of: player.duration, wide: player.videoWidth, error: player.error?.code,
      sounds: player.audioTracks?.length,
      has: Array.from(player.buffered, (_, index) => [player.buffered.start(index), player.buffered.end(index)].map(Math.round)),
    }))`).catch(async (error) => assert.fail(`${error.message} ${JSON.stringify(await page.js("[window.unplayed, ...players.map(({ readyState, networkState, error }) => [readyState, networkState, error?.code])]"))}`));
    console.log(`     ${JSON.stringify(seen)}`);
    assert.equal(seen[0].wide, 1280);
    assert.equal(seen[0].sounds, 1);
    // The test picture has every color, so there is something to see.
    const colors = await page.see(`(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 32, height: 18 });
      const pen = canvas.getContext("2d");
      pen.drawImage(players[0], 0, 0, 32, 18);
      const { data } = pen.getImageData(0, 0, 32, 18);
      return new Set(Array.from({ length: data.length / 4 }, (_, at) => data.slice(at * 4, at * 4 + 3).map((part) => part >> 6).join())).size;
    })()`);
    assert.ok(colors > 8, `${colors} colors`);
    assert.ok(!seen[0].has.some(([from, to]) => from < 100 && to > 150), "it jumped, and didn't load everything before that");
    // The tone is really in there. Nothing here plays out loud.
    await page.js(`fetch("/media/${heard}").then((answer) => answer.arrayBuffer()).then((file) => new OfflineAudioContext(1, 48000, 48000).decodeAudioData(file))
      .then((sound) => (window.loudest = sound.getChannelData(0).slice(48000, 96000).reduce((most, each) => Math.max(most, Math.abs(each)), 0)), (error) => (window.loudest = String(error))); 0`);
    assert.ok((await page.see("window.loudest")) > 0.05);
    const part = await page.js(`fetch("/media/${sha256}", { headers: { range: "bytes=1000-1999" } }).then(async (answer) => (window.part = [answer.status, (await answer.arrayBuffer()).byteLength])); 0`)
      .then(() => page.see("window.part"));
    assert.deepEqual(part, [206, 1000]);
    await quit(page);
  },

  async "leaves nothing running and nothing open"() {
    const page = await openFilm();
    const [pid] = running();
    const { origin: at, pid: written } = session();
    assert.equal(written, pid);
    assert.equal(statSync(sessionFile).mode & 0o777, 0o600);
    // `lsof` names each address the app listens on.
    const listens = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
    assert.deepEqual(listens.split("\n").filter((line) => line.startsWith("n")), [`n${new URL(at).host}`]);
    const start = performance.now();
    await quit(page);
    console.log(`     from Cmd+Q to no process: ${Math.round(performance.now() - start)} ms`);
    assert.equal(await answers(new URL(at).port), false);
    assert.deepEqual(readdirSync(data).sort(), ["backups", "port", "studio.db", "studio.lock"], "the database is whole, and no secret is left");
  },

  async "keeps its secrets to itself"() {
    const log = join(work, "app.log");
    writeFileSync(log, "");
    const began = new Date();
    await launch(app, [`alm://project/${film.id}`], { log });
    const page = await drive();
    await page.see(USABLE);
    const door = await page.ask({ ticket: "/library?x=1" });
    const enter = () => fetch(door, { redirect: "manual" });
    const entered = await enter();
    assert.deepEqual([entered.status, entered.headers.get("location"), entered.headers.get("cache-control")], [303, "/library?x=1", "no-store"]);
    const [cookie] = entered.headers.getSetCookie();
    const owner = cookie.split(/[=;]/)[1];
    assert.equal(owner.length, 64);
    assert.equal((await enter()).status, 401, "a ticket is good for one time");
    const { agent } = session();
    const isOpen = (headers) => fetch(`${origin}/api/settings`, { headers }).then(({ status }) => status);
    assert.deepEqual([await isOpen({}), await isOpen({ cookie: `alm_session=${owner}` }), await isOpen({ authorization: `Bearer ${agent}` })], [401, 200, 200]);

    // The page works, and knows neither.
    await page.js(toEnd(film.beats[2]));
    await page.ask({ type: " typed" });
    for (const place of ["/library", `/p/${film.id}/cut`, `/p/${film.id}/board`]) {
      await page.js(`history.pushState(null, "", ${JSON.stringify(place)}); dispatchEvent(new PopStateEvent("popstate")); 0`);
      await sleep(400);
    }
    const inPage = await page.js(`JSON.stringify([document.cookie, location.href, document.referrer, performance.getEntries().map(({ name }) => name), { ...localStorage }, { ...sessionStorage }, document.documentElement.outerHTML])`);
    assert.ok(inPage.includes("/api/"), "the page's own requests are in there");
    assert.equal(await page.js("document.cookie"), "");
    const [pid] = running();
    const places = {
      "the page": inPage,
      "the window's address": (await page.state()).url,
      "the process and its environment": execFileSync("/bin/ps", ["-Eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }),
    };
    await quit(page);
    places["what the app prints"] = readFileSync(log, "utf8");
    const seconds = Math.ceil((Date.now() - began) / 1000) + 5;
    places["the system's log"] = execFileSync("/usr/bin/log", ["show", "--last", `${seconds}s`, "--info", "--debug", "--predicate", `process == "alm" OR process BEGINSWITH "com.apple.WebKit"`], { encoding: "utf8", maxBuffer: 2 ** 30 });
    for (const [place, text] of Object.entries(places)) for (const secret of [owner, agent]) assert.ok(!text.includes(secret), `a secret is in ${place}`);
    let files = 0;
    for (const folder of KEPT.filter(existsSync)) {
      for (const each of statSync(folder).isDirectory() ? readdirSync(folder, { recursive: true, withFileTypes: true }) : [{ isFile: () => true, parentPath: folder, name: "" }]) {
        if (!each.isFile()) continue;
        const text = readFileSync(join(each.parentPath, each.name));
        files += 1;
        for (const secret of [owner, agent]) assert.ok(!text.includes(secret), `a secret is in ${join(each.parentPath, each.name)}`);
      }
    }
    console.log(`     in neither the page, the address, the process, ${places["the system's log"].split("\n").length} lines of log nor ${files} files`);
  },

  async "opens fast"() {
    await quit(await openFilm());
    const times = [];
    for (let run = 0; run < 6; run += 1) {
      const start = performance.now();
      const page = await open();
      await page.see(USABLE);
      times.push(Math.round(performance.now() - start));
      await sleep(1200);
      if (run === 0) await shoot(page, "storyboard");
      await quit(page);
    }
    console.log(`     from opening the app to a storyboard that takes keys: ${times.join(", ")} ms`);
    assert.ok(times.toSorted((a, b) => a - b)[3] < 2000);
  },

  async "gives the page no way to native code"() {
    const page = await openFilm();
    const left = await page.js("[typeof __TAURI_INTERNALS__, typeof __TAURI__, typeof ipc, typeof window.webkit?.messageHandlers?.ipc]");
    assert.deepEqual(left, Array(4).fill("undefined"));
    await page.js(`fetch("ipc://localhost/plugin%3Aapp%7Cversion", { method: "POST", body: "{}" })
      .then(async (answer) => (window.tried = [answer.status, await answer.text()]), (error) => (window.tried = [0, String(error)])); 0`);
    const tried = await page.see("window.tried");
    console.log(`     calling native code anyway: ${JSON.stringify(tried)}`);
    assert.notEqual(tried[0], 200);
    for (const address of ["file:///etc/hosts", "tauri://evil/", "ipc://localhost/x"]) {
      await page.js(`location.href = ${JSON.stringify(address)}; 0`);
      await sleep(200);
      assert.ok((await page.state()).url.startsWith(`${origin}/`), address);
    }
    await quit(page);
  },

  // The test build has WebKit's pretend microphone. It plays a tone to the page, and no test ever
  // listens to a room or plays a sound.
  async "listens when asked, and never looks"() {
    const page = await openFilm();
    const ask = (what) => page.js(`window.heard = null; navigator.mediaDevices.getUserMedia(${JSON.stringify(what)}).then((stream) => {
      window.stream = stream;
      window.heard = stream.getTracks().map(({ kind, label }) => kind + ": " + label).join();
    }, (error) => (window.heard = error.name)); 0`).then(() => page.see("window.heard"));
    assert.equal(await ask({ video: true }), "NotAllowedError");
    assert.equal(await ask({ audio: true, video: true }), "NotAllowedError");
    const heard = await ask({ audio: true });
    console.log(`     the page may use ${heard}`);
    assert.match(heard, /^audio: .*mock/i, "only the pretend microphone may answer in a test");
    await page.js(`window.size = null; {
      const recorder = new MediaRecorder(window.stream);
      recorder.ondataavailable = ({ data }) => (window.size = data.size);
      recorder.start();
      setTimeout(() => { recorder.stop(); window.stream.getTracks().forEach((track) => track.stop()); }, 1000);
    } 0`);
    assert.ok((await page.see("window.size")) > 1000, "a recording has something in it");
    // Once a film has played, the player holds the sound for playback, and WebKit refuses a microphone
    // without asking the app. The page has to let go first.
    await page.js(`navigator.audioSession.type = "playback"; 0`);
    assert.equal(await ask({ audio: true }), "InvalidStateError");
    await page.js(`navigator.audioSession.type = "auto"; 0`);
    assert.match(await ask({ audio: true }), /mock/i);
    await page.js("window.stream.getTracks().forEach((track) => track.stop()); 0");
    await quit(page);
  },

  async "never loses a word to quitting"() {
    const [beat] = film.beats;
    const ways = [["Cmd+Q", { cmd: "q" }], ["closing the window", { cmd: "w" }], ["the Dock's Quit", "dock"]];
    // Somebody else holds the database, so ALM can't save a thing. The only copy is in the page's own
    // storage, which WebKit keeps under the address and so under the port.
    const holder = new DatabaseSync(database);
    holder.exec("begin immediate");
    const saved = () => holder.prepare("select data ->> 'line' as line from entities where id = ?").get(beat).line;
    const kept = { port: port(), line: saved() };
    let page = await openFilm("write");
    let text = await page.js(toEnd(beat));
    const slowest = [];
    for (let round = 0; round < 20; round += 1) {
      const [name, way] = ways[round % ways.length];
      const word = ` take${round}`;
      const start = performance.now();
      await page.ask({ type: word });
      // The other two are keys and wait their turn. This one could overtake the typing.
      if (way === "dock") await page.see(`${field(beat)}.value.endsWith(${JSON.stringify(word)})`);
      await quit(page, way);
      slowest.push(Math.round(performance.now() - start));
      text += word;
      page = await open();
      await page.see(`!!${field(beat)}`);
      assert.equal(await page.js(toEnd(beat)), text, `${name}, round ${round + 1}`);
      assert.deepEqual({ port: port(), line: saved() }, kept);
    }
    console.log(`     20 of 20 kept. From the first key to a closed app: at most ${Math.max(...slowest)} ms`);
    holder.exec("rollback");
    holder.close();
    await page.menu("reload");
    await until("the studio to have every word", async () => (await inFilm()).find(({ id }) => id === beat).data.line === text);
    await quit(page);
  },

  async "undoes with and without a field"() {
    const beat = film.beats[1];
    const page = await openFilm("write");
    const before = await page.js(toEnd(beat));
    await page.ask({ type: " typed" });
    await page.see(`${field(beat)}.value.endsWith(" typed")`);
    await page.js("document.activeElement.blur(); 0");
    await page.ask({ cmd: "z" });
    await page.see(`${field(beat)}.value === ${JSON.stringify(before)}`);
    await page.menu("redo");
    await page.see(`${field(beat)}.value.endsWith(" typed")`);
    await page.menu("undo");
    await page.see(`${field(beat)}.value === ${JSON.stringify(before)}`);
    await quit(page);
  },

  async "undoes a reply's own words before ALM's changes"() {
    const beat = film.beats[1];
    const page = await openFilm("write");
    const before = await page.js(toEnd(beat));
    await page.ask({ type: " typed" });
    await page.see(`${field(beat)}.value.endsWith(" typed")`);
    await page.js(`document.activeElement.blur(); history.pushState(null, "", "/p/${film.id}/review?note=${film.finishedNote}"); dispatchEvent(new PopStateEvent("popstate")); 0`);
    const reply = `document.querySelector(".note-answer textarea")`;
    const says = (text) => page.see(`${reply}?.value === ${JSON.stringify(text)}`);
    const line = async () => (await inFilm()).find(({ id }) => id === beat).data.line;
    await says("");
    await until("the line to reach the studio", async () => (await line()) === `${before} typed`);
    await page.js(`${reply}.focus(); 0`);
    // With its capital, or macOS adds one.
    await page.ask({ type: "Still" });
    await says("Still");
    // A pause makes the next word a step of its own.
    await sleep(1200);
    await page.ask({ type: " fast" });
    await says("Still fast");
    await page.menu("undo");
    await says("Still");
    await page.menu("redo");
    await says("Still fast");
    await page.menu("undo");
    await page.menu("undo");
    await says("");
    await sleep(500);
    assert.equal(await line(), `${before} typed`, "the reply's own words go first");
    await page.menu("undo");
    await until("ALM to take back its last change", async () => (await line()) === before);
    await quit(page);
  },

  async "comes back in its place"() {
    let page = await openFilm();
    await page.ask({ frame: [90, 70, 1111, 777] });
    await sleep(500);
    // Two clicks on the empty top bar zoom the window. On a word they are the page's.
    await page.ask({ click: [320, 26, 2] });
    await until("the window to zoom", async () => (await page.state()).frame[2] > 1211);
    await sleep(1000);
    const zoomed = (await page.state()).frame;
    const [x, y] = await page.js(`(() => { const box = document.querySelector(".topbar textarea").getBoundingClientRect(); return [box.x + 20, box.y + box.height / 2]; })()`);
    await page.ask({ click: [x, y, 2] });
    await sleep(1000);
    assert.deepEqual((await page.state()).frame, zoomed);
    await page.ask({ frame: [90, 70, 1111, 777] });
    await page.menu("zoom-in");
    await sleep(700);
    const { frame } = await page.state();
    await shoot(page, "zoomed");
    await quit(page);
    page = await open();
    await page.see(USABLE);
    assert.deepEqual((await page.state()).frame, frame);
    assert.equal(await page.js("document.documentElement.style.getPropertyValue('--shell-zoom')"), "1.1");
    await page.menu("zoom-same");
    await page.ask({ full: true });
    await until("full screen", async () => (await page.state()).full);
    await sleep(1500);
    assert.equal(await page.js("document.documentElement.hasAttribute('data-shell-full')"), true);
    await shoot(page, "full-screen");
    // macOS drops keys while a window grows, so not by key.
    await quit(page, { menu: "quit" });
    page = await open();
    await page.see(USABLE);
    await until("full screen", async () => (await page.state()).full);
    await sleep(1500);
    await page.ask({ full: false });
    await until("the old size", async () => {
      const now = await page.state();
      return !now.full && now.frame.every((side, index) => Math.abs(side - frame[index]) < 2);
    });
    await sleep(2000);
    await quit(page, { menu: "quit" });
  },

  async "opens alm:// links"() {
    const scene = film.scenes[5];
    const there = `location.search.includes("scene=${scene}") && location.search.includes("f=") && !/[?&]t=/.test(location.search) && location.href`;
    let page = await open(`alm://project/${film.id}/scene/${scene}?t=1.5`);
    const cold = await page.see(there);
    await page.js("window.same = true; 0");
    execFileSync("/usr/bin/open", ["-a", app, `alm://project/${film.id}/scene/${scene}?t=3`]);
    await page.see(`location.href !== ${JSON.stringify(cold)} && ${there}`);
    const frame = (href) => Number(new URL(href).searchParams.get("f"));
    assert.equal(frame(await page.js("location.href")) - frame(cold), 1.5 * film.fps);
    execFileSync("/usr/bin/open", ["-a", app, "alm://open/library"]);
    await page.see(`location.pathname === "/library"`);
    assert.equal(await page.js("window.same"), true, "a link must not reload the page");
    const [first] = running();
    execFileSync("/usr/bin/open", ["-n", app]);
    await sleep(1500);
    assert.deepEqual(running(), [first], "a second copy must give way to the first");
    await quit(page);
  },

  async "handles files"() {
    const name = `Verify ${process.pid} — cut 4.1.svg`;
    const picture = join(work, name);
    writeFileSync(picture, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="#c46631"/></svg>');
    // Short, because a socket's path may not be long.
    const home = realpathSync(mkdtempSync("/tmp/alm-"));
    const downloads = join(home, "Downloads");
    mkdirSync(downloads);
    // Its films move there too, so this studio is empty.
    await launch(app, ["alm://open/library"], { home });
    const page = await drive(home);
    await page.see(`!!document.querySelector(".page")`);
    await sleep(500);
    for (const stage of ["enter", "move", "move", "drop"]) {
      const taken = await page.ask({ drag: [stage, picture, 700, 400] });
      if (stage === "drop") assert.equal(taken, true);
      await sleep(250);
    }
    const asset = await until("the dropped file to reach the studio", async () => {
      const { entities } = await read("/api/sync?scope=studio", home);
      return entities.find(({ kind, data }) => kind === "asset" && data.name === name);
    });
    const saved = [name, name.replace(".svg", " 2.svg")].map((file) => join(downloads, file));
    try {
      for (const path of saved) {
        await page.js(`location.assign("/media/${asset.data.sha256}?name=" + encodeURIComponent(${JSON.stringify(name)})); 0`);
        await until(path, () => existsSync(path));
        assert.equal(readFileSync(path, "utf8"), readFileSync(picture, "utf8"));
      }
      // Two of one file at once. It is large, so the second begins while the first is on its way.
      const large = join(work, "large.zip");
      writeFileSync(large, randomFillSync(Buffer.alloc(LARGE)));
      const sha256 = await hashOf(large);
      const studio = await Studio.in(join(filmsIn(home), "data/session.json"));
      await studio.upload(large, { sha256, bytes: LARGE, name: "large.zip", mime: "application/zip", rights: "unknown" });
      const twins = [1, 2].map((count) => join(downloads, `large${count === 1 ? "" : ` ${count}`}.zip`));
      saved.push(...twins);
      for (const path of twins) {
        await page.js(`location.assign("/media/${sha256}?name=large.zip"); 0`);
        await until(path, () => existsSync(`${path}.download`));
      }
      assert.ok(existsSync(`${twins[0]}.download`), "the first was still on its way");
      for (const path of twins) {
        await until(path, () => existsSync(path));
        assert.equal(await hashOf(path), sha256);
      }
      assert.ok((await page.state()).url.includes("/library"), "a download must not replace the page");
    } finally {
      for (const path of saved) rmSync(path, { force: true });
    }
    await quit(page);
    rmSync(home, { recursive: true, force: true });
  },

  async "fills the screen and copies a picture"() {
    const page = await openFilm();
    // Both need a real press, so the page gets a button for each.
    await page.js(`for (const [name, left, run] of [
      ["full", 300, () => document.querySelector(".room").requestFullscreen()],
      ["copy", 500, () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 8, height: 8 });
        canvas.getContext("2d").fillRect(0, 0, 8, 8);
        const png = new Promise((done) => canvas.toBlob(done, "image/png"));
        return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      }],
    ]) {
      const button = Object.assign(document.createElement("button"), { textContent: name });
      button.style = "position: fixed; z-index: 9999; width: 100px; height: 60px; top: 300px; left: " + left + "px";
      button.onclick = () => run().then(() => (window[name] = "yes"), (error) => (window[name] = String(error)));
      document.body.append(button);
    } 0`);
    const mine = execFileSync("/usr/bin/pbpaste");
    await sleep(1000);
    await page.ask({ click: [550, 330, 1] });
    // A script from outside counts as a press of its own, and WebKit then drops the copy it began.
    await sleep(700);
    assert.equal(await page.see("window.copy"), "yes");
    const board = execFileSync("/usr/bin/osascript", ["-e", "clipboard info"], { encoding: "utf8" });
    execFileSync("/usr/bin/pbcopy", { input: mine });
    assert.match(board, /PNG/);
    await page.ask({ click: [350, 330, 1] });
    await sleep(700);
    assert.equal(await page.see("window.full"), "yes");
    assert.equal(await page.js("document.fullscreenElement?.className"), "room");
    await page.js("document.exitFullscreen(); 0");
    await page.see("!document.fullscreenElement");
    await sleep(2000);
    await quit(page, { menu: "quit" });
  },

  async "gives a talk's audience a window of its own"() {
    const page = await openFilm();
    // The slides say hello to the page that opened them, which they could not from the browser.
    await page.js(`{
      window.link = new BroadcastChannel("alm.talk.${film.id}");
      window.link.onmessage = ({ data }) => (window.heard = JSON.stringify(data));
      const button = document.createElement("button");
      button.style = "position: fixed; z-index: 9999; width: 100px; height: 60px; top: 300px; left: 300px";
      button.onclick = () => (window.opened = !!window.open("/show/${film.id}", "audience", "popup,width=1280,height=720"));
      document.body.append(button);
    } 0`);
    await sleep(500);
    await page.ask({ click: [350, 330, 1] });
    // On a locked Mac, macOS itself takes 20 seconds to give any app a second web page.
    console.log(`     the slides say ${await page.see("window.heard", 60_000)}`);
    // The film's player asks for playback only, which would refuse the microphone before the app is asked.
    assert.equal(await page.js("window.opened"), true);
    // Quitting takes both windows.
    await quit(page);
  },

  async "says why when it can't start, and starts once it can"() {
    await quit(await openFilm());
    const troubles = [
      // With a backup it would come back by itself.
      ["there is no backup", () => {
        for (const file of [database, backups]) renameSync(file, `${file}.kept`);
        writeFileSync(database, GARBAGE);
      }, () => {
        assert.equal(readFileSync(database, "utf8"), GARBAGE, "a damaged file stays as it is");
        assert.equal(existsSync(backups), false);
        for (const file of [database, backups]) renameSync(`${file}.kept`, file);
      }],
      ["can't write to its own folder", () => chmodSync(data, 0o500), () => chmodSync(data, 0o700)],
    ];
    for (const [words, breakIt, mendIt] of troubles) {
      breakIt();
      try {
        const page = await open();
        await until("the offline page", async () => (await page.state()).url.startsWith("tauri://"));
        const says = await page.see(`document.body.innerText.includes(${JSON.stringify(words)}) && document.body.innerText`);
        console.log(`     ${says.replace(/\s+/g, " ").replaceAll(tmpdir(), "")}`);
        await sleep(600);
        await shoot(page, `offline-${words.split(" ").at(-1)}`);
        assert.equal(await answers(port()), false, "no server may run behind the offline page");
        mendIt();
        await page.menu("reload");
        await page.see(`location.origin === ${JSON.stringify(origin)} && document.body.innerText.length > 100`);
        await quit(page);
      } finally {
        for (const file of [database, backups]) if (existsSync(`${file}.kept`)) renameSync(`${file}.kept`, file);
        chmodSync(data, 0o700);
      }
    }
  },

  async "comes back from a backup by itself, and says so"() {
    // Their names sort by time. Only a few of them stay, so counting them says nothing.
    const newest = () => readdirSync(backups).filter((name) => name.endsWith(".db")).sort().at(-1);
    const before = newest();
    let page = await openFilm("write");
    // It makes one right after each start.
    await until("a backup", () => newest() !== before);
    const beat = film.beats[3];
    const text = await page.js(toEnd(beat));
    await page.ask({ type: " after it" });
    const line = async () => (await inFilm()).find(({ id }) => id === beat).data.line;
    await until("the studio to have it", async () => (await line()) === `${text} after it`);
    await quit(page);
    writeFileSync(database, GARBAGE);
    page = await openFilm("write");
    const notice = `document.querySelector('[role="alertdialog"]')`;
    const says = await page.see(`${notice}?.innerText.includes("Spending is stopped.") && ${notice}.innerText`);
    console.log(`     ${says.replace(/\s+/g, " ").replaceAll(homedir(), "~")}`);
    await shoot(page, "recovered");
    const [folder] = readdirSync(join(data, "quarantine"));
    assert.equal(readFileSync(join(data, "quarantine", folder, "studio.db"), "utf8"), GARBAGE, "a damaged file stays as it is");
    // The backup didn't have it, and the window did.
    await until("the studio to have it again", async () => (await line()) === `${text} after it`);
    const { epoch, recovery } = await read("/api/sync?scope=studio");
    assert.deepEqual([epoch, recovery], [1, undefined], "an agent hears nothing of where the files are");
    await page.js(`${notice}.querySelector("button").click(); 0`);
    await page.see(`!${notice}`);
    await quit(page);
    page = await openFilm("write");
    await sleep(500);
    assert.equal(await page.js(`!!${notice}`), false);
    await quit(page);
  },

  async "never gives up its port by itself"() {
    await quit(await openFilm());
    const mine = port();
    const sheet = (page) => until("the question", async () => {
      const found = (await page.state())?.sheet;
      return found?.buttons.length === 3 && found;
    });
    let leave = await squat(mine);
    cleanups.push(() => leave());
    let page = await open();
    const asked = await sheet(page);
    console.log(`     ${JSON.stringify(asked)}`);
    await shoot(page, "port");
    const button = (name) => page.ask({ answer: asked.buttons.indexOf(name) });
    assert.ok(asked.text.some((text) => text.includes(`port ${mine}`)));
    assert.equal((await page.state()).url, null, "there is no page yet");
    // It is still taken, so it asks again and changes nothing.
    await button("Try again");
    await sleep(1000);
    await sheet(page);
    assert.equal(port(), mine);
    await leave();
    await button("Try again");
    await page.see(`location.origin === ${JSON.stringify(origin)}`);
    await quit(page);

    leave = await squat(mine);
    page = await open();
    await sheet(page);
    await button("Not now");
    await page.see(`location.protocol === "tauri:" && document.body.innerText.includes("Your edits are safe")`);
    assert.equal(port(), mine);
    await quit(page);

    page = await open();
    await sheet(page);
    await button("Open without the edits waiting on this computer");
    await page.see(`location.hostname === "127.0.0.1"`);
    assert.notEqual(port(), mine);
    assert.equal(await page.js("location.port"), port());
    await quit(page);
    // From here on it stays there, also with the old one free again.
    await leave();
    origin = `http://127.0.0.1:${port()}`;
    page = await openFilm();
    assert.equal(await page.js("location.origin"), origin);
    await quit(page);
  },

  async "updates itself"() {
    const manifest = (version, archive, url = `${FEED}/alm/alm-${version}.app.tar.gz`) => {
      feed.files.set(`/alm/alm-${version}.app.tar.gz`, archive);
      feed.files.set("/alm/latest.json", JSON.stringify({
        version,
        platforms: { "darwin-aarch64": { url, signature: readFileSync(newer.signature, "utf8") } },
        dmg: { url: `${FEED}/alm/alm-${version}.dmg`, signature: "", sha256: "" },
      }));
    };
    const archive = readFileSync(newer.archive);
    const sheet = (page, words) => until(words, async () => {
      const found = (await page.state())?.sheet;
      return found?.text.some((text) => text.includes(words)) && found;
    });
    const scene = film.scenes[7];
    let page = await open(`alm://project/${film.id}/scene/${scene}?t=1`);
    await page.see(`location.search.includes("f=")`);
    assert.equal((await page.state()).version, "0.1.0");

    feed.files.clear();
    await page.menu("update");
    await sheet(page, "could not check");
    await page.ask({ answer: 0 });

    manifest("0.1.1", archive, "https://example.com/alm/alm-0.1.1.app.tar.gz");
    await page.menu("update");
    await sheet(page, "refused");
    await page.ask({ answer: 0 });

    const broken = Buffer.from(archive);
    broken[broken.length >> 1] ^= 1;
    manifest("0.1.1", broken);
    await page.menu("update");
    await sheet(page, "0.1.1 is ready");
    await shoot(page, "update");
    await page.ask({ answer: 0 });
    await sheet(page, "could not install");
    await page.ask({ answer: 0 });

    // A newer number on the same signed archive.
    manifest("0.1.2", archive);
    await page.menu("update");
    await sheet(page, "0.1.2 is ready");
    await page.ask({ answer: 0 });
    await sheet(page, "could not install");
    await page.ask({ answer: 0 });
    assert.equal((await page.state()).version, "0.1.0");

    // By itself, at launch.
    manifest("0.1.1", archive);
    await quit(page);
    page = await open();
    await page.see(USABLE);
    const spot = await page.js("location.href");
    assert.ok(spot.includes(scene));
    await sheet(page, "0.1.1 is ready");
    const [before] = running();
    const start = performance.now();
    await page.ask({ answer: 0 });
    await until("a new process", () => running().length === 1 && running()[0] !== before, 60_000);
    page.close();
    page = await drive();
    await page.see(USABLE);
    console.log(`     from "Install and Restart" to the same scene: ${Math.round(performance.now() - start)} ms`);
    assert.equal((await page.state()).version, "0.1.1");
    assert.deepEqual(readdirSync(work).filter((name) => name.endsWith(".app")), [`${NAME}.app`], "the app keeps the name it has");
    assert.equal(await page.js("location.href"), spot);
    await page.menu("update");
    await sheet(page, "newest on Stable");
    await page.ask({ answer: 0 });

    // The page only tells the studio. The app hears it from its server, and looks at once.
    const choose = (updateChannel) =>
      page.js(`fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: '{ "updateChannel": "${updateChannel}" }' }); 0`);
    manifest("0.1.2-nightly.20261225.4", archive);
    await choose("nightly");
    await sheet(page, "0.1.2-nightly.20261225.4 is ready");
    await page.ask({ answer: 1 });
    // "Later" was about Nightly, so another channel asks again.
    await choose("stable");
    await sheet(page, "0.1.2-nightly.20261225.4 is ready");
    // The channel changes under the question. So its yes installs nothing, which would fail here, and the app asks anew.
    await choose("nightly");
    await until("the choice", async () => (await read("/api/settings")).settings.updateChannel === "nightly");
    await page.ask({ answer: 0 });
    await sheet(page, "0.1.2-nightly.20261225.4 is ready");
    await page.ask({ answer: 1 });
    manifest("0.1.1", archive);
    await page.menu("update");
    await sheet(page, "newest on Nightly");
    await page.ask({ answer: 0 });
    await quit(page);

    // It is still Nightly after a start, and the first look waits for the studio to say so.
    page = await open();
    await page.see(USABLE);
    await page.menu("update");
    await sheet(page, "newest on Nightly");
    await page.ask({ answer: 0 });
    await quit(page);
  },
};

const cleanups = [];
async function cleanUp() {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}
// `verify.mjs | head` closes the pipe. The run must still reach its cleanup, or its stack stays.
process.stdout.on("error", () => {});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => cleanUp().then(() => process.exit(1)));
let failed = 0;
try {
  assert.deepEqual(running(), [], "The test app is already open");
  // A window on a sleeping display is never drawn.
  const awake = spawn("/usr/bin/caffeinate", ["-u", "-d", "-t", "3600"], { stdio: "ignore" });
  cleanups.push(() => awake.kill());
  older = build(builds, "0.1.0");
  newer = build(builds, "0.1.1");
  forget();
  install(older.app);
  cleanups.push(async () => {
    for (const pid of running()) process.kill(pid, "SIGKILL");
    await gone();
    forget(app, older.app, newer.app);
    rmSync(work, { recursive: true, force: true });
  });

  // The very first start, on a Mac that has never seen ALM: no server, no database and no setting.
  assert.equal(existsSync(data), false);
  const first = await open();
  await first.see(`location.hostname === "127.0.0.1" && document.body.innerText.length > 20`);
  ({ origin } = session());
  assert.equal(origin, `http://127.0.0.1:${port()}`);
  assert.equal(await first.js("location.origin"), origin);
  assert.deepEqual((await read("/api/sync?scope=studio")).entities, []);
  await shoot(first, "first-start");
  console.log("ok   starts by itself, with no server and no database");

  // A film to work on. The demo does what only the director may, so the test goes in with a ticket.
  for (const name of ["last-fork", "nine-oclock"]) {
    const file = join(repo, "seed/demo", `${name}.storyboard.json`);
    execFileSync("cargo", ["run", "--locked", "--quiet", "--package", "alm-api", "--", "import-storyboard", file, "--session", sessionFile], { cwd: repo, stdio: ["ignore", "ignore", 2] });
  }
  const proxy = await startSigningProxy(await first.ask({ ticket: "/" }), sessionFile);
  // The proxy answers from this process, so nothing here may wait in the way of it.
  await promisify(execFile)(process.execPath, [join(repo, "apps/web/demo/demo.mjs"), proxy.url]);
  await proxy.stop();
  const { entities } = await read("/api/sync?scope=studio");
  const project = entities.find(({ kind, data }) => kind === "project" && data.title === "The Last Fork");
  const inside = (await read(`/api/sync?scope=project&project=${project.id}`)).entities;
  const ordered = (kind) => inside.filter((each) => each.kind === kind).sort((a, b) => (a.data.order < b.data.order ? -1 : 1));
  const scenes = ordered("scene");
  const beats = scenes.filter(({ data }) => data.status === "open").map(({ id }) => ordered("beat").find(({ data }) => data.sceneId === id && data.line)?.id);
  film = { id: project.id, fps: project.data.fps, scenes: scenes.map(({ id }) => id), beats: beats.filter(Boolean), finishedNote: inside.find(({ kind, data }) => kind === "note" && data.state === "done").id };
  await quit(first);

  feed = startFeed();
  await feed.up();
  cleanups.push(feed.down);

  for (const [name, step] of Object.entries(steps)) {
    if (only.length > 0 && !only.some((word) => name.includes(word))) continue;
    try {
      await step();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n${error.stack}`);
      for (const pid of running()) process.kill(pid, "SIGKILL");
      await gone();
      install(older.app);
    }
  }
} finally {
  await cleanUp();
}
process.exitCode = failed > 0 ? 1 : 0;
