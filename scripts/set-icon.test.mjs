import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashOf, Studio } from "./studio-client.mjs";
import { setIcon } from "./set-icon.mjs";

const folder = mkdtempSync(join(tmpdir(), "alm-icon-"));
const stack = spawn(process.execPath, [fileURLToPath(new URL("dev-stack.mjs", import.meta.url)), "--json", "--web", "none", "--no-seed"], { stdio: ["ignore", "pipe", "ignore"] });
const { sessionFile } = JSON.parse(await new Promise((done) => createInterface({ input: stack.stdout }).once("line", done)));
after(async () => {
  stack.kill("SIGTERM");
  await new Promise((done) => stack.once("exit", done));
  rmSync(folder, { recursive: true, force: true });
});

const studio = await Studio.in(sessionFile);
const draw = (name, color) => {
  const path = join(folder, name);
  writeFileSync(path, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${color}"/></svg>`);
  return path;
};
const all = async () => (await studio.call("/api/sync?scope=studio")).entities;
const kitOf = async (id) => (await all()).find((entity) => entity.id === id).data;

test("a product gets a picture file as its icon, once, and another one takes its place", async () => {
  const first = await setIcon(studio, "Radio", draw("radio.svg", "red"));
  assert.deepEqual([first.made, first.changed], [true, true]);
  const { iconAssetId, logoAssetIds } = await kitOf(first.id);
  const icon = (await all()).find(({ id }) => id === iconAssetId);
  assert.deepEqual([icon.data.rights, icon.data.workspace, logoAssetIds], ["unknown", "studio", []]);
  assert.match(icon.data.rightsNote, /Not for films/);

  assert.deepEqual(await setIcon(studio, "radio ", join(folder, "radio.svg")), { id: first.id, made: false, changed: false });
  await setIcon(studio, "Radio", draw("other.svg", "blue"));
  assert.notEqual((await kitOf(first.id)).iconAssetId, iconAssetId);
  assert.equal((await all()).filter(({ kind }) => kind === "brand").length, 1);
});

test("a file ALM had before keeps what is written about it", async () => {
  const path = draw("sign.svg", "green");
  const before = await studio.upload(path, { sha256: await hashOf(path), bytes: statSync(path).size, name: "sign.svg", mime: "image/svg+xml", rights: "unknown" });
  const { id } = await setIcon(studio, "Sign", path);
  assert.equal((await kitOf(id)).iconAssetId, before);
  assert.equal((await all()).find((entity) => entity.id === before).data.rightsNote, undefined);
});

test("a private product and its icon stay private", async () => {
  const { id } = await setIcon(studio, "Field Safety", draw("hat.svg", "orange"), { isPrivate: true });
  const { workspace, iconAssetId } = await kitOf(id);
  assert.equal(workspace, "private");
  assert.equal((await all()).find((entity) => entity.id === iconAssetId).data.workspace, "private");
  await assert.rejects(setIcon(studio, "Field Safety", draw("hat.svg", "orange")), /Add --private/);
  await assert.rejects(setIcon(studio, "Radio", draw("radio.svg", "red"), { isPrivate: true }), /Leave out --private/);
  await assert.rejects(setIcon(studio, "Radio", join(folder, "radio.icns")), /PNG first/);
});
