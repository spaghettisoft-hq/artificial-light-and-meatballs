#!/usr/bin/env node
// Drives the real Mac app like a person: launch, type and quit, links, files, a studio that goes
// away, and an update. Everything is a throwaway on this Mac. It leaves no app installed and no
// link scheme behind.
//
//   npm --prefix apps/web run build && node apps/desktop/scripts/verify.mjs [--shots <folder>] [step ...]
//
// It shows a window for a few minutes. The Mac may be locked.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  build, desktop, drive, FEED, forget, gone, launch, NAME, running, sleep, startFeed, startStack, startStudio, STUDIO, until,
} from "./test-app.mjs";

const { values: options, positionals: only } = parseArgs({ options: { shots: { type: "string" } }, allowPositionals: true });
const repo = join(desktop, "../..");
const builds = join(repo, ".run/desktop-verify");
// The updater refuses to work through a symbolic link, and the temporary folder is behind one.
const work = realpathSync(mkdtempSync(join(tmpdir(), "alm-desktop-")));
const app = join(work, `${NAME}.app`);
if (options.shots) mkdirSync(options.shots, { recursive: true });

let api, studio, feed, film, older, newer;

async function call(path, body) {
  const init = body && { method: "POST", headers: { "content-type": "application/json", "x-alm": "1" }, body: JSON.stringify(body) };
  const answer = await fetch(api + path, init);
  assert.ok(answer.ok, `${path}: ${answer.status}`);
  return answer.json();
}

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
  await page.see("!!window.navigation || !!history.state || document.body.innerText.length > 100");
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

const steps = {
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
      assert.ok((await page.state()).url.startsWith(STUDIO), address);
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
    // The studio takes no writes, so the only copy is on this Mac.
    studio.rules.refuse = ({ method, url }) => method === "POST" && url.startsWith("/api/changes");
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
      const kept = await page.js(toEnd(beat));
      assert.equal(kept, text, `${name}, round ${round + 1}`);
    }
    console.log(`     20 of 20 kept. From the first key to a closed app: at most ${Math.max(...slowest)} ms`);
    studio.rules.refuse = () => false;
    await page.menu("reload");
    await until("the studio to have every word", async () => {
      const { entities } = await call(`/api/sync?scope=project&project=${film.id}`);
      return entities.find(({ id }) => id === beat).data.line === text;
    });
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
    const line = async () => (await call(`/api/sync?scope=project&project=${film.id}`)).entities.find(({ id }) => id === beat).data.line;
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
    await launch(app, ["alm://open/library"], home);
    const page = await drive(home);
    await page.see(`!!document.querySelector(".page")`);
    await sleep(500);
    for (const stage of ["enter", "move", "move", "drop"]) {
      const taken = await page.ask({ drag: [stage, picture, 700, 400] });
      if (stage === "drop") assert.equal(taken, true);
      await sleep(250);
    }
    const asset = await until("the dropped file to reach the studio", async () => {
      const { entities } = await call("/api/sync?scope=studio");
      return entities.find(({ kind, data }) => kind === "asset" && data.name === name);
    });
    const saved = [name, name.replace(".svg", " 2.svg")].map((file) => join(downloads, file));
    try {
      for (const path of saved) {
        await page.js(`location.assign("/media/${asset.data.sha256}?name=" + encodeURIComponent(${JSON.stringify(name)})); 0`);
        await until(path, () => existsSync(path));
        assert.equal(readFileSync(path, "utf8"), readFileSync(picture, "utf8"));
      }
      // Two of one file at once, and the second is there first.
      const twins = [3, 4].map((count) => join(downloads, name.replace(".svg", ` ${count}.svg`)));
      saved.push(...twins);
      let release;
      let held = 0;
      const first = new Promise((done) => (release = done));
      studio.rules.hold = ({ url }) => (url.startsWith("/media/") && url.includes("name=") && held++ === 0 ? first : null);
      for (const path of twins) {
        await page.js(`location.assign("/media/${asset.data.sha256}?name=" + encodeURIComponent(${JSON.stringify(name)})); 0`);
        await until(path, () => existsSync(`${path}.download`) || existsSync(path));
      }
      await sleep(1000);
      assert.equal(held, 2);
      assert.deepEqual(twins.map((path) => existsSync(path)), [false, false], "neither may take its name yet");
      release();
      for (const path of twins) {
        await until(path, () => existsSync(path));
        assert.equal(readFileSync(path, "utf8"), readFileSync(picture, "utf8"));
      }
      assert.ok((await page.state()).url.includes("/library"), "a download must not replace the page");
    } finally {
      studio.rules.hold = () => null;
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

  async "shows the offline page and comes back"() {
    await quit(await openFilm());
    await studio.down();
    const page = await open();
    await until("the offline page", async () => (await page.state()).url.startsWith("tauri://"));
    await page.see(`document.body.innerText.includes("unplugged")`);
    await sleep(600);
    await shoot(page, "offline");
    await studio.up();
    await page.see(USABLE);
    // Losing the studio later must not take the page away, even on Reload.
    await sleep(1000);
    await studio.down();
    await page.js("window.same = true; 0");
    await page.menu("reload");
    const sheet = await until("a word about it", async () => (await page.state())?.sheet);
    assert.ok(sheet.text.some((text) => text.includes("not answering")));
    await page.ask({ answer: 0 });
    assert.equal(await page.js("window.same"), true);
    await studio.up();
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
    await sheet(page, "up to date");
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

  const stack = startStack([join(repo, "scripts/dev-stack.mjs"), "--json", "--web", "built"]);
  cleanups.push(stack.stop);
  api = (await stack.ready).api;
  execFileSync(process.execPath, [join(repo, "apps/web/demo/demo.mjs"), api], { stdio: "ignore" });
  const { entities } = await call("/api/sync?scope=studio");
  const project = entities.find(({ kind, data }) => kind === "project" && data.title === "The Last Fork");
  const inside = (await call(`/api/sync?scope=project&project=${project.id}`)).entities;
  const ordered = (kind) => inside.filter((each) => each.kind === kind).sort((a, b) => (a.data.order < b.data.order ? -1 : 1));
  const scenes = ordered("scene");
  const beats = scenes.filter(({ data }) => data.status === "open").map(({ id }) => ordered("beat").find(({ data }) => data.sceneId === id && data.line)?.id);
  film = { id: project.id, fps: project.data.fps, scenes: scenes.map(({ id }) => id), beats: beats.filter(Boolean), finishedNote: inside.find(({ kind, data }) => kind === "note" && data.state === "done").id };

  studio = startStudio(api);
  await studio.up();
  cleanups.push(studio.down);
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
      studio.rules.refuse = () => false;
      await studio.up().catch(() => {});
      for (const pid of running()) process.kill(pid, "SIGKILL");
      await gone();
      install(older.app);
    }
  }
} finally {
  await cleanUp();
}
process.exitCode = failed > 0 ? 1 : 0;
