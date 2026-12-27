import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Controls } from "../../../../engines/audio/manifest.ts";
import { SayIt } from "../board/SayIt";
import { RoughVoice } from "../cast/RoughVoice";
import { roughSample } from "../cast/samples";
import { type EntityOf, newId } from "../protocol";
import type { ToolEntry } from "../protocol/tools";
import { RequestError, type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { canLend } from "./recordings";

let store: Store;
let studio: FakeStudio;
const VOICE = { engine: "scratch" as const, voiceId: "af_heart", speed: 1 };
const LINE = "You came back.";

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  ({ store, studio } = await openFilm([{ id: "s", beats: [{ id: "b", line: LINE }] }]));
});
afterEach(() => {
  cleanup();
  store.close();
  vi.restoreAllMocks();
});

/** Puts a voice that takes direction on this computer, in the place of whichever there was. */
const speakWith = (id: string, controls: Controls) =>
  act(() => void studio.setTools({
    entries: [
      ...studio.tools.entries.filter(({ kind }) => kind !== "tts"),
      { id, kind: "tts", version: "1", name: id, description: "", recommended: true, requires: [], sizeBytes: 1, license: { name: "MIT" }, custom: false, installed: true, status: "installed", controls } as ToolEntry,
    ],
  }));
const jobs = () => [...studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "voice" ? [one] : []));
const end = (id: string, patch: Record<string, unknown>) => act(() => studio.write({ label: "Done", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 1, patch }] }).then(() => undefined));
const EMOTION: Controls = { emotion: { type: "string", title: "Emotion", enum: ["sad", "calm"] }, swing: { type: "number", title: "Swing", minimum: 0, maximum: 1, multipleOf: 0.5 } };

it("forgets what the next model doesn't have, and never sends it", async () => {
  await speakWith("actor", { ...EMOTION, gloom: { type: "boolean", title: "Gloom" } });
  render(<StoreProvider store={store}><SayIt projectId={PROJECT} beatIds={["b"]} /></StoreProvider>);
  await userEvent.click(await screen.findByRole("button", { name: "Direct a voice" }));
  await userEvent.click(screen.getByRole("button", { name: "sad" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Gloom" }));
  await speakWith("other", { emotion: { type: "string", title: "Emotion", enum: ["sad"] } });
  await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Gloom" })).toBeNull());
  await userEvent.click(screen.getByRole("button", { name: "Say it this way ($0)" }));
  await waitFor(() => expect(jobs()).toHaveLength(1));
  expect(jobs()[0]?.data.input).toMatchObject({ beatId: "b", text: LINE, emotion: "sad" });
  expect(jobs()[0]?.data.input).not.toHaveProperty("controls");
});

it("lets him ask again once the studio refused, stopped or failed a sample", async () => {
  await studio.write({ label: "Cast", ops: [{ op: "create", kind: "character", id: "ann", projectId: null, data: { name: "Ann", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", voice: VOICE } }] });
  await waitFor(() => expect(store.get("character", "ann")).toBeTruthy());
  await speakWith("actor", EMOTION);
  render(<StoreProvider store={store}><RoughVoice character={store.get("character", "ann") as EntityOf<"character">} line={LINE} /></StoreProvider>);
  await userEvent.click(await screen.findByText("Try some direction"));
  await userEvent.click(screen.getByRole("button", { name: "sad" }));
  const make = () => screen.getByRole<HTMLButtonElement>("button", { name: "Say it this way" });

  vi.spyOn(store.api, "createJob").mockRejectedValueOnce(new RequestError(422, "That recording is blocked."));
  await userEvent.click(make());
  await waitFor(() => expect(store.notice?.text).toBe("That recording is blocked."));
  await waitFor(() => expect(make().disabled).toBe(false));

  for (const [index, last] of [{ status: "cancelled" }, { status: "failed", error: "It ran out of memory." }].entries()) {
    await userEvent.click(make());
    await waitFor(() => expect(jobs()).toHaveLength(index + 1));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Making it now" }).disabled).toBe(true);
    await end(jobs().at(-1)!.id, last);
    await waitFor(() => expect(make().disabled).toBe(false));
  }
  screen.getByText("It ran out of memory.");
});

it("never plays a line that somebody directed, or in a copied voice, as how a voice sounds", async () => {
  const sound = (name: string) => studio.addMedia(`${name}.wav`, "audio/wav", name, { sha256: name, projectId: null, rights: "cleared" });
  const [plain, sad, copied] = ["plain", "sad", "copied"].map(sound);
  const said = (assetId: string | undefined, more: object) => ({ op: "create" as const, kind: "job", id: newId(), projectId: null, data: { type: "voice", status: "succeeded", attempt: 1, input: { text: LINE, voice: VOICE, ...more }, result: { assetId } } });
  await studio.write({ label: "Said", ops: [said(sad, { emotion: "sad" }), said(copied, { referenceAudio: plain, consentVerified: true })] });
  await waitFor(() => expect(store.list("job")).toHaveLength(2));
  expect(roughSample(store, VOICE, LINE)).toEqual({ state: "none" });
  const first = said(plain, {});
  await studio.write({ label: "Said", ops: [first, said(sad, { controls: { swing: 1 } })] });
  await waitFor(() => expect(store.list("job")).toHaveLength(4));
  expect(roughSample(store, VOICE, LINE)).toMatchObject({ state: "ready", asset: { id: plain } });
});

it("shows only the recordings that may lend their voice to this film", async () => {
  await studio.write({ label: "Another", ops: [{ op: "create", kind: "project", id: "secret", projectId: null, data: { type: "commercial", title: "Ours", stage: "board", workspace: "private", fps: 24, aspect: "16:9", archived: false } }] });
  const add = (name: string, facts: object = {}, mime = "audio/wav") => studio.addMedia(`${name}.wav`, mime, name, { sha256: name, projectId: null, rights: "cleared", ...facts });
  const fine = add("fine", { projectId: PROJECT });
  const blocked = add("blocked", { rights: "blocked" });
  const silent = add("silent", { silentOnly: true }, "video/mp4");
  const own = add("own", { workspace: "private" });
  const elsewhere = add("elsewhere", { projectId: "secret", workspace: "private" });
  const [ofBlocked, ofSilent, ofOwn] = [blocked, silent, own].map((from, index) => add(`from ${index}`, { madeFrom: [add(`between ${index}`, { madeFrom: [from] })] }));
  await waitFor(() => expect(store.get("asset", ofOwn)).toBeTruthy());
  const lend = (id: string | undefined, project: string | null) => canLend(store, store.get("asset", id)!, project);
  expect(lend(fine, PROJECT)).toBe(true);
  for (const id of [blocked, silent, own, elsewhere, ofBlocked, ofSilent, ofOwn]) expect(lend(id, PROJECT), store.get("asset", id)?.data.name).toBe(false);
  expect([own, elsewhere, ofOwn].map((id) => lend(id, "secret"))).toEqual([true, true, true]);
  // Someone in the cast of every film has only what every film has.
  expect([lend(fine, null), lend(own, null)]).toEqual([false, false]);

  await speakWith("actor", { referenceAudio: { type: "string", format: "asset", title: "Sounds like" } });
  render(<StoreProvider store={store}><SayIt projectId={PROJECT} beatIds={["b"]} /></StoreProvider>);
  await userEvent.click(await screen.findByRole("button", { name: "Direct a voice" }));
  await userEvent.click(screen.getByRole("button", { name: "Pick a recording" }));
  await screen.findByTitle("fine.wav");
  for (const name of ["blocked", "own", "elsewhere", "from 0", "from 1", "from 2"]) expect(screen.queryByTitle(`${name}.wav`), name).toBeNull();
});
