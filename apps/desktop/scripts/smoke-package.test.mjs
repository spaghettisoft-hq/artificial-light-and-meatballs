import assert from "node:assert/strict";
import { test } from "node:test";
import { collectDescendants, findLeft } from "./smoke-package.mjs";

const HOME = "/tmp/alm-smoke-1/Ann O'Neil's Studio";
const [WINDOWS, UNIX] = [{ requireTimestamps: true }, { requireTimestamps: false }];
const pidsOf = (all, root, options) => collectDescendants(all, root, options).map(({ pid }) => pid);
const timeless = ({ created: _, ...one }) => one;
/** What Windows says of a program whose beginning it won't tell, and what nobody should ever say. */
const NO_TIMES = [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, "5100"];

const app = { pid: 100, parent: 50, command: "alm", created: 5_000 };
const worker = { pid: 200, parent: 100, command: "node main.js", created: 5_100 };
const ffmpeg = { pid: 300, parent: 200, command: "ffmpeg -i clip.mp4", created: 5_200 };
const stranger = { pid: 400, parent: 1, command: "explorer.exe", created: 9_000 };

test("finds children and theirs", () => {
  const all = [ffmpeg, stranger, app, worker];
  assert.deepEqual(pidsOf(all, app.pid, WINDOWS), [200, 300]);
  assert.deepEqual(pidsOf(all.map(timeless), app.pid, UNIX), [200, 300]);
  // On a Mac and Linux an app that has ended is out of the list, and a child may still name it for a moment.
  assert.deepEqual(pidsOf([ffmpeg, stranger, worker].map(timeless), app.pid, UNIX), [200, 300]);
  // Two that began in the same millisecond.
  assert.deepEqual(pidsOf([app, { ...worker, created: app.created }, ffmpeg], app.pid, WINDOWS), [200, 300]);
});

test("on Windows, whoever has no time is nobody's child and nobody's parent", () => {
  for (const created of NO_TIMES) {
    const without = (one) => ({ ...one, created });
    assert.deepEqual(pidsOf([without(app), worker, ffmpeg], app.pid, WINDOWS), [], `the app: ${created}`);
    assert.deepEqual(pidsOf([app, without(worker), ffmpeg], app.pid, WINDOWS), [], `one between them: ${created}`);
    assert.deepEqual(pidsOf([app, worker, without(ffmpeg)], app.pid, WINDOWS), [200], `the last: ${created}`);
    assert.deepEqual(pidsOf([app, worker, ffmpeg].map(without), app.pid, WINDOWS), [], `all: ${created}`);
  }
  assert.deepEqual(pidsOf([app, worker, ffmpeg].map(timeless), app.pid, WINDOWS), []);
});

test("a program that is its own parent, or a ring of them, comes to an end", () => {
  const idle = [{ pid: 0, parent: 0, command: "Idle" }, { pid: 4, parent: 0, command: "System" }];
  assert.deepEqual(pidsOf(idle, 0, UNIX), [4]);
  assert.deepEqual(pidsOf(idle.map((one) => ({ ...one, created: 1_000 })), 0, WINDOWS), [4]);
  const ring = [{ ...app, parent: 300 }, worker, ffmpeg];
  assert.deepEqual(pidsOf(ring.map(timeless), app.pid, UNIX), [200, 300]);
  assert.deepEqual(pidsOf(ring.map((one) => ({ ...one, created: 5_000 })), app.pid, WINDOWS), [200, 300]);
});

test("on Windows, whoever is older than the app is no child of it, also when the app has the number of its parent", () => {
  const system = ["csrss.exe", "winlogon.exe", "dwm.exe"].map((command, index) => ({ pid: 600 + index, parent: app.pid, command, created: 1_000 }));
  const theirs = { pid: 700, parent: 601, command: "fontdrvhost.exe", created: 8_000 };
  assert.deepEqual(pidsOf([...system, theirs, app, worker, ffmpeg], app.pid, WINDOWS), [200, 300]);
  // The same further down, under a program that the worker started.
  assert.deepEqual(pidsOf([{ ...system[0], parent: ffmpeg.pid }, app, worker, ffmpeg], app.pid, WINDOWS), [200, 300]);
  // Once the app has ended, nobody can tell whose they are. Whoever it had is in `seen` by then.
  assert.deepEqual(pidsOf([...system, worker], app.pid, WINDOWS), []);
});

const inside = { ...stranger, command: `${HOME}/resources/runtime/node` };
const known = (...all) => new Map(all.map(({ pid, command, created }) => [pid, { command, created }]));

test("on Windows, only a program that was seen before and began at the same time is left, or one of that folder", () => {
  const seen = known(worker, ffmpeg);
  assert.deepEqual(findLeft([worker, stranger], seen, HOME, WINDOWS), [worker]);
  // Somebody new has the number, once with another command and once with the same.
  assert.deepEqual(findLeft([{ ...worker, command: "svchost.exe" }, { ...ffmpeg, created: 9_999 }], seen, HOME, WINDOWS), []);
  for (const created of NO_TIMES) {
    const undated = { ...worker, created };
    assert.deepEqual(findLeft([undated], seen, HOME, WINDOWS), [], `now: ${created}`);
    assert.deepEqual(findLeft([worker], known(undated), HOME, WINDOWS), [], `then: ${created}`);
    assert.deepEqual(findLeft([undated], known(undated), HOME, WINDOWS), [], `both: ${created}`);
    // Nobody else has that folder.
    assert.deepEqual(findLeft([{ ...inside, created }], seen, HOME, WINDOWS).length, 1);
  }
});

test("on a Mac and Linux, the number and the command are enough", () => {
  const seen = known(...[worker, ffmpeg].map(timeless));
  assert.deepEqual(findLeft([worker, stranger, inside].map(timeless), seen, HOME, UNIX), [worker, inside].map(timeless));
  assert.deepEqual(findLeft([{ ...timeless(worker), command: "zsh" }], seen, HOME, UNIX), []);
});
