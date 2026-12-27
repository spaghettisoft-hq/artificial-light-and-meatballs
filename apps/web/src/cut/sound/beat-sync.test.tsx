import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../../protocol";
import type { ToolEntry } from "../../protocol/tools";
import { type ProjectFilm, useProjectFilm } from "../../player";
import { go } from "../../shell/router";
import { type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import { makeCut } from "../actions";
import CutRoom from "../CutRoom";

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;
let cutId: string;
let song: string;

function Stage() {
  film = useProjectFilm(PROJECT);
  return null;
}
const beats = (frames: number) => ({ type: "frames" as const, frames });

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  // Cut at 50 and 98 frames, which is a little after 2 and 4 seconds. It ends at 146.
  ({ store, studio } = await openFilm([50, 48, 48].map((frames, at) => ({ id: `s${at}`, beats: [{ id: `b${at}`, line: `Line ${at}`, advance: beats(frames) }] }))));
  go(`/p/${PROJECT}/edit`);
  const { unmount } = render(<StoreProvider store={store}><Stage /></StoreProvider>);
  cutId = makeCut(store, film) ?? "";
  unmount();
  await settled(store);
  song = studio.addMedia("Waltz.wav", "audio/wav", "song", { sha256: "song", projectId: PROJECT, rights: "cleared" });
  const scores = [{ id: "waltz", name: "Waltz", assetId: song, rights: "cleared" as const }];
  await studio.write({ label: "Score", ops: [{ op: "patch", id: song, baseRev: 1, patch: { durationMs: 20_000 } }, { op: "patch", id: cutId, baseRev: store.get("cut", cutId)?.rev ?? 0, patch: { mix: { ...store.get("cut", cutId)!.data.mix, scores, activeScoreId: "waltz" } } }] });
  await waitFor(() => expect(store.get("cut", cutId)?.data.mix.scores).toHaveLength(1));
});
afterEach(() => {
  cleanup();
  store.close();
  go("/");
  vi.restoreAllMocks();
});

async function listen(): Promise<void> {
  go(`/p/${PROJECT}/edit?view=sound&cut=${cutId}`);
  render(<StoreProvider store={store}><Stage /><CutRoom projectId={PROJECT} /></StoreProvider>);
  await screen.findByRole("button", { name: "Cut on the beat" });
}
const jobs = () => [...studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "audio" ? [one] : []));
const asked = async (does: string) => waitFor(() => {
  const job = jobs().find(({ data }) => data.input.does === does && data.status === "queued");
  if (!job) throw new Error(`Nobody asked for ${does}.`);
  return job;
});
const answer = (id: string, result: object) => studio.write({ label: "Done", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 1, patch: { status: "succeeded", result } }] });
const cutsAt = (id = cutId) => store.get("cut", id)?.data.sections.reduce<number[]>((all, { frames }) => [...all, (all.at(-1) ?? 0) + frames], []);
/** Half a second apart, for as long as the film. */
const steady = { bpm: 120, beatsSec: Array.from({ length: 20 }, (_, n) => n / 2), confidence: 0.9 };

it("cuts on the beat in one step, moves nothing that is heard, and one undo takes it back", async () => {
  await listen();
  expect(cutsAt()).toEqual([50, 98, 146]);
  const { mix } = store.get("cut", cutId)!.data;
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  const job = await asked("beats");
  expect(job.data.input).toEqual({ does: "beats", assetId: song });
  await act(() => answer(job.id, steady));
  await waitFor(() => expect(cutsAt()).toEqual([48, 96, 146]));
  expect(store.get("cut", cutId)?.data.mix).toEqual(mix);
  expect(store.notice?.text).toMatch(/2 cuts are on the beat/);
  await settled(store);
  act(() => store.undo());
  expect(cutsAt()).toEqual([50, 98, 146]);

  // The beats of a file are found once.
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  await waitFor(() => expect(cutsAt()).toEqual([48, 96, 146]));
  expect(jobs()).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  await waitFor(() => expect(store.notice?.text).toMatch(/on a beat already/));
});

it("leaves an approved cut as it is, and goes on in a new version", async () => {
  await studio.write({ label: "Approve", ops: [{ op: "patch", id: cutId, baseRev: studio.entities.get(cutId)?.rev ?? 0, patch: { status: "approved" } }] });
  await waitFor(() => expect(store.get("cut", cutId)?.data.status).toBe("approved"));
  await listen();
  const approved = structuredClone(store.get("cut", cutId)?.data);
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  await act(async () => void (await answer((await asked("beats")).id, steady)));
  await waitFor(() => expect(store.list("cut", PROJECT)).toHaveLength(2));
  expect(store.get("cut", cutId)?.data).toEqual(approved);
  const next = store.list("cut", PROJECT).find(({ id }) => id !== cutId);
  expect(cutsAt(next?.id)).toEqual([48, 96, 146]);
  expect(next?.data).toMatchObject({ status: "draft", parentId: cutId });
});

it("moves nothing when there is no beat, or when the worker couldn't listen", async () => {
  await listen();
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  await act(async () => void (await answer((await asked("beats")).id, { bpm: 97, beatsSec: [1, 2, 3], confidence: 0.1 })));
  await waitFor(() => expect(store.notice?.text).toMatch(/no clear beat in Waltz/));
  expect(cutsAt()).toEqual([50, 98, 146]);
});

it("plays the music a little faster so that the film ends on a beat, and keeps the one before", async () => {
  const faster = newId();
  await listen();
  await userEvent.click(screen.getByRole("button", { name: "End on the beat" }));
  await act(async () => void (await answer((await asked("beats")).id, steady)));
  const { id, data } = await asked("tempo");
  // The film ends at 146 frames, and the nearest beat is at 6 seconds.
  expect(data.input).toEqual({ does: "tempo", assetId: song, tempo: 6 / (146 / 24) });
  // The answer is here before its file, as it can be on a slow line.
  await act(() => answer(id, { assetId: faster }));
  expect(store.get("cut", cutId)?.data.mix.activeScoreId).toBe("waltz");
  studio.addMedia("Waltz (−1.4%).wav", "audio/wav", "faster", { id: faster, sha256: "faster", projectId: PROJECT, rights: "cleared" });
  await act(() => studio.write({ label: "Timed", ops: [{ op: "patch", id: faster, baseRev: 1, patch: { durationMs: 20_200 } }] }));
  await waitFor(() => expect(store.get("cut", cutId)?.data.mix.scores.map(({ assetId }) => assetId)).toEqual([song, faster]));
  const { mix } = store.get("cut", cutId)!.data;
  expect(mix.scores.find(({ id: one }) => one === mix.activeScoreId)?.assetId).toBe(faster);
  await settled(store);
  act(() => store.undo());
  expect(store.get("cut", cutId)?.data.mix).toMatchObject({ activeScoreId: "waltz", scores: [{ assetId: song }] });
});

it("lets go of a wish once the music or the length of the film is another one", async () => {
  const patch = (fields: Record<string, unknown>) => act(() => studio.write({ label: "From another window", ops: [{ op: "patch", id: cutId, baseRev: studio.entities.get(cutId)?.rev ?? 0, patch: fields }] }).then(() => undefined));
  const now = () => store.get("cut", cutId)!.data;
  const isBusy = () => screen.getByRole<HTMLButtonElement>("button", { name: "Cut on the beat" }).disabled;
  const other = studio.addMedia("Polka.wav", "audio/wav", "polka", { sha256: "polka", projectId: PROJECT, rights: "cleared" });
  const polka = { id: "polka", name: "Polka", assetId: other, rights: "cleared" as const };
  const waltz = now().mix.scores[0]!;
  await listen();

  // Another file under the same score, while ALM listens to the one before.
  await userEvent.click(screen.getByRole("button", { name: "Cut on the beat" }));
  const listening = await asked("beats");
  expect(isBusy()).toBe(true);
  await patch({ mix: { ...now().mix, scores: [{ ...waltz, assetId: other }] } });
  await waitFor(() => expect(store.notice?.text).toMatch(/changed meanwhile/));
  expect(isBusy()).toBe(false);
  await act(() => answer(listening.id, steady));
  expect(cutsAt()).toEqual([50, 98, 146]);

  // The beats are known by now. The music gets fitted, and the film gets shorter meanwhile.
  await patch({ mix: { ...now().mix, scores: [waltz, polka] } });
  act(() => film.player.setScore("waltz"));
  await userEvent.click(screen.getByRole("button", { name: "End on the beat" }));
  const first = await asked("tempo");
  const { sections } = now();
  await patch({ sections: sections.slice(0, 2) });
  await waitFor(() => expect(isBusy()).toBe(false));
  const faster = studio.addMedia("Waltz (+1%).wav", "audio/wav", "faster", { sha256: "faster", projectId: PROJECT, rights: "cleared" });
  await act(() => answer(first.id, { assetId: faster }));
  expect(now().mix.scores.map(({ id }) => id)).toEqual(["waltz", "polka"]);

  // He listens to the other one while it is fitted. The answer comes, and it isn't about that one.
  await patch({ sections });
  await userEvent.click(screen.getByRole("button", { name: "End on the beat" }));
  const second = await asked("tempo");
  act(() => film.player.setScore("polka"));
  await act(() => answer(second.id, { assetId: faster }));
  expect(now().mix.scores.map(({ id }) => id)).toEqual(["waltz", "polka"]);
  expect(store.notice?.text).toMatch(/changed meanwhile/);

  // Taken off the cut.
  act(() => film.player.setScore("waltz"));
  await userEvent.click(screen.getByRole("button", { name: "End on the beat" }));
  const third = await asked("tempo");
  await patch({ mix: { ...now().mix, scores: [polka], activeScoreId: "polka" } });
  await act(() => answer(third.id, { assetId: faster }));
  expect(now().mix.scores.map(({ id }) => id)).toEqual(["polka"]);
});

it("makes music and sounds only where a model for them is, with whatever that model can be told", async () => {
  await listen();
  expect(screen.queryByRole("button", { name: "Make music or a sound" })).toBeNull();
  const model = (id: string, kind: ToolEntry["kind"], more: Partial<ToolEntry> = {}) =>
    ({ id, kind, version: "1", name: id, description: "", recommended: true, requires: [], sizeBytes: 1, license: { name: "MIT" }, custom: false, installed: true, status: "installed", controls: { gloom: { type: "integer", title: "Gloom", minimum: 0, maximum: 10 } }, ...more }) as ToolEntry;
  const { entries } = studio.tools;
  await act(() => void studio.setTools({ entries: [...entries, model("band", "music", { missingPack: "packs/band/pack.json" })] }));
  expect(screen.queryByRole("button", { name: "Make music or a sound" }), "It needs its pack.").toBeNull();
  await act(() => void studio.setTools({ entries: [...entries, model("band", "music"), model("foley", "sfx_text")] }));
  await userEvent.click(await screen.findByRole("button", { name: "Make music or a sound" }));
  const make = () => screen.getByRole<HTMLButtonElement>("button", { name: "Make it here ($0)" });
  expect(make().disabled).toBe(true);
  await userEvent.click(screen.getByRole("radio", { name: "Sound effect" }));
  await userEvent.type(screen.getByRole("textbox", { name: "What you want to hear" }), "A door slams");
  await userEvent.click(make());
  const job = await asked("sfx_text");
  expect(job.data.input).toEqual({ does: "sfx_text", prompt: "A door slams" });
  const slam = studio.addMedia("A door slams.wav", "audio/wav", "slam", { sha256: "slam", projectId: PROJECT, rights: "cleared" });
  await act(() => studio.write({ label: "Timed", ops: [{ op: "patch", id: slam, baseRev: 1, patch: { durationMs: 1_000 } }] }));
  await act(() => answer(job.id, { assetId: slam }));
  act(() => film.player.seek(24));
  await userEvent.click(await screen.findByRole("button", { name: "Put A door slams in here" }));
  const effects = () => store.get("cut", cutId)?.data.mix.tracks.filter(({ role }) => role === "effects").flatMap(({ clips }) => clips);
  expect(effects()).toMatchObject([{ assetId: slam, at: 24, in: 0, frames: 24 }]);
  await settled(store);
  act(() => store.undo());
  expect(effects() ?? []).toEqual([]);
});
