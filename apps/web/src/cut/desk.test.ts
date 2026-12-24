import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StripSurface } from "../player";
import { ProjectFilm } from "../player/project/project-film";
import type { DataOf, Section } from "../protocol";
import type { Store } from "../store";
import { Disk } from "../store/disk";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { cutsOf, lookFor, makeCut } from "./actions";
import { Desk } from "./desk";
import { startNext } from "./next-version";
import { slotsOf } from "./cards/styles";
import { addScore, addStop, setLevel } from "./edit/mix";
import { remove, restyle, split, trimToLength } from "./edit/moves";
import { type Edit, shotsOf } from "./edit/shots";
import { trimGrip } from "./strip/trimming";

let store: Store;
let studio: FakeStudio;
let reload: () => Promise<Store>;
let film: ProjectFilm;
let leave: () => void;
const moved = vi.fn();

beforeEach(async () => {
  const beat = { advance: { type: "frames" as const, frames: 48 } };
  ({ store, studio, reload } = await openFilm([
    { id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", speaker: "NONNA", ...beat }] },
    { id: "s2", title: "End", beats: [{ id: "b2", line: "Al Dente", speaker: "On screen", ...beat }] },
  ]));
  film = new ProjectFilm(store, PROJECT);
  moved.mockReset();
  localStorage.clear();
});
afterEach(async () => {
  leave();
  film.dispose();
  await settled(store);
  store.close();
});

function sit(cutId = makeCut(store, film) ?? ""): Desk {
  const desk = new Desk(store, film, moved);
  desk.show(cutId);
  leave = desk.open();
  return desk;
}
const lengths = (desk: Desk) => desk.cut?.data.sections.map(({ frames }) => frames);
const title = (desk: Desk): Section & { type: "card" } => {
  const card = desk.cut?.data.sections.at(-1);
  if (card?.type !== "card") throw new Error("The film ends on a card.");
  return card;
};
/** The card as it is on his screen, with this in the line he is in. */
const asSeen = (desk: Desk, slot: string, words: string) => {
  const card = desk.edit?.sections.at(-1);
  if (card?.type !== "card") throw new Error("The film ends on a card.");
  const { [slot]: _, ...text } = card.text;
  return { ...card, text: words ? { ...text, [slot]: words } : text };
};
/** Words in the last card that no change has yet. `before` is what he saw there. */
const keep = (cutId: string, slot: string, words: string, before: string, from = store) => {
  const card = store.get("cut", cutId)?.data.sections.at(-1);
  if (card?.type !== "card") throw new Error("The film ends on a card.");
  from.typed.keep({ cutId, seen: { ...card, text: { ...card.text, ...(before && { [slot]: before }) } }, slot, words, before, says: card.text[slot] });
};
const cardIn = (from: Store, cutId: string | undefined, id: string) => {
  const card = from.get("cut", cutId)?.data.sections.find((section) => section.id === id);
  return card?.type === "card" ? card.text.title : undefined;
};
const say = (words: string) => (section: Section): Section => (section.type === "card" ? { ...section, text: { title: words } } : section);

describe("the desk", () => {
  it("freezes the storyboard, and the storyboard moves on without it", () => {
    const desk = sit();
    expect(desk.cut?.data).toMatchObject({ name: "Cut 01", basis: { s1: 1, s2: 1 }, format: { fps: 24 } });
    expect(store.get("project", PROJECT)?.data).toMatchObject({ stage: "cut", mainCutId: desk.cut?.id });
    store.change("Edit", (tx) => tx.patch("beat", "b2", { line: "Overcooked" }));
    expect(title(desk).text.title).toBe("Al Dente");
    expect(makeCut(store, film)).not.toBeNull();
    expect(cutsOf(store, PROJECT).map(({ data }) => data.name)).toEqual(["Cut 02", "Cut 01"]);
  });

  it("plays an edit while it is made, saves it once, and takes it back", () => {
    const desk = sit();
    const [first] = desk.cut?.data.sections ?? [];
    const shorter = (edit: Edit) => trimToLength(edit, first?.id ?? "", "tail", 28);
    desk.preview(shorter);
    expect(film.player.getState().film?.frames).toBe(76);
    expect(lengths(desk)).toEqual([48, 48]);
    desk.commit("Trim a shot", shorter);
    expect(lengths(desk)).toEqual([28, 48]);
    expect(store.undo()?.label).toBe("Trim a shot");
    expect(lengths(desk)).toEqual([48, 48]);
    expect(film.player.getState().film?.frames).toBe(96);
  });

  it("saves a fader on the move as one step", async () => {
    const desk = sit();
    for (const level of [-1, -2, -3]) desk.nudge("Set the dialogue level", (edit) => setLevel(edit, "music", level));
    expect(desk.edit?.mix.tracks.at(-1)).toMatchObject({ id: "score", gainDb: -3 });
    expect(desk.cut?.data.mix.tracks).toHaveLength(0);
    await vi.waitFor(() => expect(desk.cut?.data.mix.tracks).toHaveLength(1));
    store.undo();
    expect(desk.cut?.data.mix.tracks).toHaveLength(0);
  });

  it("leaves an approved cut alone, and starts the next one", async () => {
    const desk = sit();
    const old = desk.cut;
    store.change("Approve", (tx) => tx.patch("cut", old?.id ?? "", { status: "approved" }));
    const card = title(desk);
    desk.change("Change a title", (edit) => restyle(edit, card.id, say("Say it once")));
    expect(desk.cut?.data).toMatchObject({ name: "Cut 02", parentId: old?.id, status: "draft" });
    expect(moved).toHaveBeenCalledWith(desk.cut?.id);
    expect(title(desk).text.title).toBe("Say it once");
    expect(store.notice?.text).toBe("Cut 01 is approved, so this is Cut 02.");
    expect(store.get("cut", old?.id)?.data.sections).toEqual(old?.data.sections);
    await settled(store);
    expect(studio.entities.get(desk.cut?.id ?? "")).toBeDefined();
  });

  it("gives a new cut the brand's type, and an older one only when he asks", async () => {
    const before = sit();
    const old = before.cut;
    expect(old?.data).not.toHaveProperty("look");
    store.change("Approve", (tx) => tx.patch("cut", old?.id ?? "", { status: "approved" }));
    await settled(store);
    const kit = { name: "Al Dente", version: 1, logoAssetIds: [], fonts: ["Mona Sans"], colors: [{ name: "Paper", hex: "#FFF2DF" }, { name: "Ink", hex: "#241F1D" }], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
    await studio.write({ label: "Kit", ops: [{ op: "create", kind: "brand", id: "kit", projectId: null, data: kit }] });
    store.change("Wear it", (tx) => tx.patch("project", PROJECT, { brandId: "kit" }));
    const look = { head: { family: "Mona Sans" }, ground: "#FFF2DF", ink: "#241F1D", accent: "#241F1D" };
    await vi.waitFor(() => expect(lookFor(store, old)).toEqual(look));
    expect(store.get("cut", makeCut(store, film))?.data.look).toEqual(look);
    expect(store.get("cut", old?.id)?.data).toEqual({ ...old?.data, status: "approved" });
    before.dress(look);
    expect(before.cut?.data).toMatchObject({ look, parentId: old?.id, status: "draft", sections: old?.data.sections });
    expect(store.get("cut", old?.id)?.data).not.toHaveProperty("look");
    // Once it has a look, a newer kit has nothing to offer it.
    expect(lookFor(store, before.cut)).toBeUndefined();
  });

  /** He makes two edits offline, and the cut is approved meanwhile. The studio has refused them. */
  const editApart = async (alsoDo = (_desk: Desk): void => undefined) => {
    const desk = sit();
    const old = desk.cut;
    if (!old) throw new Error("There is a cut to edit.");
    await settled(store);
    studio.isDown = true;
    window.dispatchEvent(new Event("offline"));
    desk.change("Change a title", (edit) => restyle(edit, title(desk).id, say("Say it once")));
    desk.change("Trim", (edit) => ({ ...edit, sections: edit.sections.map((section, index) => (index === 0 ? { ...section, frames: 30 } : section)) }));
    alsoDo(desk);
    await studio.write({ label: "Approve", ops: [{ op: "patch", id: old.id, baseRev: studio.entities.get(old.id)?.rev ?? 0, patch: { status: "approved" } }] });
    studio.isDown = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.lostEdits()).toMatchObject([{ isFixed: true }]));
    return { old, card: title(desk).id };
  };
  const goOn = (from: Store, id: string) => {
    const cut = from.get("cut", id);
    if (!cut) throw new Error("The cut is still here.");
    return startNext(from, { ...cut, projectId: PROJECT }, "Keep your words").cutId;
  };

  it("puts every edit he made offline in the next one, when the cut was approved meanwhile", async () => {
    const { old, card } = await editApart();
    const cutId = goOn(store, old.id);
    await settled(store);
    expect(studio.entities.get(cutId)?.data).toMatchObject({ name: "Cut 02", parentId: old.id, status: "draft" });
    expect(cardIn(store, cutId, card)).toBe("Say it once");
    expect(store.get("cut", cutId)?.data.sections[0]?.frames).toBe(30);
    expect(store.get("cut", old.id)?.data.sections).toEqual(old.data.sections);
    expect(store.lostEdits()).toEqual([]);
  });

  it("puts a caption that he typed offline in it too", async () => {
    const { old } = await editApart((desk) => {
      const [caption] = desk.edit?.captions ?? [];
      if (!caption) throw new Error("Somebody speaks in this cut.");
      desk.rewordCaption(caption, "Typed on the train");
      desk.flush();
    });
    const cutId = goOn(store, old.id);
    await settled(store);
    const now = studio.entities.get(cutId);
    expect(now?.kind === "cut" && now.data.captions?.map(({ text }) => text)).toEqual(["Typed on the train", ...(old.data.captions ?? []).slice(1).map(({ text }) => text)]);
    expect(store.get("cut", old.id)?.data.captions).toEqual(old.data.captions);
    expect(store.lostEdits()).toEqual([]);
  });

  it.each([true, false])("puts what two tabs did apart in new versions, and none of it is gone (sent without an answer: %s)", async (isSent) => {
    const desk = sit();
    const old = desk.cut;
    if (!old) throw new Error("There is a cut to edit.");
    const card = title(desk).id;
    await settled(store);
    studio.isDown = true;
    window.dispatchEvent(new Event("offline"));
    const other = await reload();
    const write = (from: Store, words: string, frames?: number) => {
      const cut = from.get("cut", old.id);
      if (!cut) throw new Error("Both tabs have the cut.");
      const sections = cut.data.sections.map((section, index) => (section.id === card ? say(words)(section) : index === 0 && frames ? { ...section, frames } : section));
      from.change("Change a title", (tx) => tx.patch("cut", old.id, { sections }));
    };
    write(store, "First");
    write(store, "First tab");
    await new Promise((resolve) => setTimeout(resolve, 5));
    write(other, "Second tab", 30);
    if (isSent) await new Promise((resolve) => setTimeout(resolve, 50));
    await Promise.all([store.saved(), other.saved()]);
    leave();
    store.close();
    other.close();
    await studio.write({ label: "Approve", ops: [{ op: "patch", id: old.id, baseRev: studio.entities.get(old.id)?.rev ?? 0, patch: { status: "approved" } }] });
    studio.isDown = false;
    store = await reload();
    const isAsked = () => vi.waitFor(() => expect(new Set(store.lostEdits().map(({ isFixed }) => isFixed))).toEqual(new Set([true])));
    await isAsked();
    // A crash on the way changes nothing. What went over what is on this device too.
    const reopen = async () => {
      await store.saved();
      store.close();
      store = await reload();
      await isAsked();
    };
    await reopen();

    const second = goOn(store, old.id);
    expect(cardIn(store, second, card)).toBe("Second tab");
    // What the first tab says is in no version yet, so he is asked again.
    await isAsked();
    await reopen();
    const first = goOn(store, old.id);
    await settled(store);
    const inStudio = (id: string) => {
      const cut = studio.entities.get(id);
      return cut?.kind === "cut" ? [cut.data.sections[0]?.frames, cardIn(store, id, card)] : [];
    };
    expect([inStudio(second), inStudio(first)]).toEqual([[30, "Second tab"], [48, "First tab"]]);
    expect(store.lostEdits()).toEqual([]);
  });

  it.each([0, 1, 2].flatMap((writes) => [true, false].map((hasJournal) => ({ writes, hasJournal }))))("has them all after a crash on the way there, with $writes writes on disk and the journal kept: $hasJournal", async ({ writes, hasJournal }) => {
    const { old, card } = await editApart();
    await store.saved();
    studio.isDown = true;
    const write = Disk.prototype.write;
    let left = writes;
    const outbox = vi.spyOn(Disk.prototype, "write").mockImplementation(function (this: Disk, batch) {
      // The page is gone, so this one never lands.
      if ((batch.save?.length ?? 0) + (batch.remove?.length ?? 0) > 0 && left-- <= 0) return new Promise<void>(() => undefined);
      return write.call(this, batch);
    });
    goOn(store, old.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    store.close();
    outbox.mockRestore();
    if (!hasJournal) localStorage.clear();
    studio.isDown = false;
    store = await reload();
    await vi.waitFor(() => expect(store.get("cut", old.id)?.data.status).toBe("approved"));
    // Either the next version has them or he is still asked, and then he can press it again.
    await vi.waitFor(() => expect(store.waitingCount === 0 || store.lostEdits().length > 0).toBe(true));
    if (store.lostEdits().length > 0) goOn(store, old.id);
    await settled(store);
    const next = cutsOf(store, PROJECT).filter(({ id }) => id !== old.id);
    expect(next.length).toBeGreaterThan(0);
    for (const { id } of next) {
      const cut = studio.entities.get(id);
      expect(cut?.kind === "cut" && [cut.data.parentId, cut.data.sections[0]?.frames]).toEqual([old.id, 30]);
      expect(cardIn(store, id, card)).toBe("Say it once");
    }
    const approved = studio.entities.get(old.id);
    expect(approved?.kind === "cut" && approved.data.sections).toEqual(old.data.sections);
    expect(store.lostEdits()).toEqual([]);
  });

  it("puts words back on a card that a crash took away", async () => {
    const id = makeCut(store, film) ?? "";
    keep(id, "title", "Half a thou", "Al Dente");
    const desk = sit(id);
    await vi.waitFor(() => expect(title(desk).text.title).toBe("Half a thou"));
    expect(store.notice).toBeNull();
  });

  it("has the last letters after a crash that localStorage didn't live through", async () => {
    const desk = sit();
    await settled(store);
    const { id } = title(desk);
    const start = title(desk).text.title;
    // The pause that would save them never comes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const words of ["H", "Ha", "Half a thou"]) desk.type(title(desk), "title", words);
    vi.useRealTimers();
    // This waits until they are on disk.
    await store.typed.take(() => false);
    localStorage.clear();
    const next = await reload();
    expect(cardIn(next, desk.cut?.id, id)).toBe(start);
    const nextFilm = new ProjectFilm(next, PROJECT);
    const again = new Desk(next, nextFilm, moved);
    again.show(desk.cut?.id);
    const out = again.open();
    await vi.waitFor(() => expect(title(again).text.title).toBe("Half a thou"));
    out();
    nextFilm.dispose();
    await settled(next);
    next.close();
  });

  it("asks for the cut's own film when he leaves", async () => {
    const desk = sit();
    desk.change("Stop the music", (edit) => addStop(edit, 10, 24));
    await settled(store);
    leave();
    await vi.waitFor(() => expect([...studio.entities.values()].filter((each) => each.kind === "job").map(({ data }) => (data as DataOf<"job">).input)).toEqual([{ cutId: desk.cut?.id, preset: "review" }]));
  });
});

describe("what follows an edit", () => {
  const renders = () => [...studio.entities.values()].filter((each) => each.kind === "job" && (each.data as DataOf<"job">).type === "render");

  it("asks for a new film when he leaves right after an edit, though the old one is still on the cut", async () => {
    const desk = sit();
    await settled(store);
    await studio.write({ label: "Rendered", ops: [{ op: "patch", id: desk.cut?.id ?? "", baseRev: 1, patch: { renderAssetId: "old", status: "ready" } }] });
    await vi.waitFor(() => expect(desk.cut?.data.renderAssetId).toBe("old"));
    desk.change("Stop the music", (edit) => addStop(edit, 10, 24));
    leave();
    await vi.waitFor(() => expect(renders()).toHaveLength(1));
  });

  it("asks for nothing when he only looked", async () => {
    const desk = sit();
    await settled(store);
    await studio.write({ label: "Rendered", ops: [{ op: "patch", id: desk.cut?.id ?? "", baseRev: 1, patch: { renderAssetId: "old", status: "ready" } }] });
    await vi.waitFor(() => expect(desk.cut?.data.renderAssetId).toBe("old"));
    leave();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(renders()).toHaveLength(0);
  });

  it("plays the score that undo brings back, and leaves alone one he is only trying", async () => {
    const desk = sit();
    const heard = () => film.player.getState().scoreId;
    const music = { sha256: "a", name: "Boil.wav", mime: "audio/wav", bytes: 1, media: "audio" as const, durationMs: 9000, rights: "cleared" as const, origin: "upload" as const, silentOnly: false, workspace: "studio" as const, tags: [], derived: {} };
    await studio.write({ label: "Music", ops: ["boil", "simmer"].map((id) => ({ op: "create" as const, kind: "asset", id, projectId: null, data: music })) });
    await vi.waitFor(() => expect(store.get("asset", "simmer")).toBeDefined());
    desk.change("Try Boil", (edit) => addScore(edit, "boil", music));
    desk.change("Try Simmer", (edit) => addScore(edit, "simmer", music));
    const [boil, simmer] = desk.cut?.data.mix.scores.map(({ id }) => id) ?? [];
    expect(heard()).toBe(simmer);
    store.undo();
    expect(desk.cut?.data.mix.activeScoreId).toBe(boil);
    expect(heard()).toBe(boil);
    store.redo();
    expect(heard()).toBe(simmer);
    film.player.setScore(boil ?? null);
    desk.change("Stop the music", (edit) => addStop(edit, 10, 24));
    expect(heard()).toBe(boil);
  });
});

describe("somebody else at the same cut", () => {
  const onTitle = (desk: Desk, words: string) => fromElsewhere(desk, (data) => ({ sections: data.sections.map((section) => (section.id === title(desk).id ? say(words)(section) : section)) }));
  const firstId = (desk: Desk) => desk.cut?.data.sections[0]?.id ?? "";

  it("keeps what they did during a drag, to other shots and to the mix", async () => {
    const desk = sit();
    await settled(store);
    const drag = (edit: Edit) => trimToLength(edit, firstId(desk), "tail", 28);
    desk.preview(drag);
    await onTitle(desk, "From the iPad");
    await fromElsewhere(desk, ({ mix }) => ({ mix: { ...mix, duckDb: -30 } }));
    // He sees both while he still holds the shot.
    expect(desk.edit?.sections.at(-1)).toMatchObject({ text: { title: "From the iPad" } });
    desk.commit("Trim a shot", drag);
    expect(lengths(desk)).toEqual([28, 48]);
    expect(title(desk).text.title).toBe("From the iPad");
    expect(desk.cut?.data.mix.duckDb).toBe(-30);
    await settled(store);
    expect(studio.entities.get(desk.cut?.id ?? "")?.data).toMatchObject({ mix: { duckDb: -30 } });
    expect(store.undo()?.label).toBe("Trim a shot");
    expect(title(desk).text.title).toBe("From the iPad");
  });

  it("merges with the shot as it was when he took hold of it, not when he first moved", async () => {
    const desk = sit();
    await settled(store);
    const take = { sha256: "t", name: "take.mp4", mime: "video/mp4", bytes: 1, media: "video" as const, frames: 48, fps: 24, rights: "cleared" as const, origin: "upload" as const, silentOnly: false, workspace: "studio" as const, tags: [], derived: {} };
    await studio.write({ label: "A take", ops: [{ op: "create", kind: "asset", id: "take", projectId: null, data: take }] });
    const clip = (frames: number): Section => ({ id: "clip", type: "clip", assetId: "take", in: 0, frames, fit: "cover", muted: true });
    await fromElsewhere(desk, ({ sections }) => ({ sections: [clip(48), ...sections.slice(1)] }));
    const [shot] = desk.edit ? shotsOf(desk.edit) : [];
    if (!shot) throw new Error("There is no shot.");
    const surface = { say: () => undefined, view: { toX: (frame: number) => frame } } as unknown as StripSurface;
    const grip = trimGrip({ shot, index: 0, side: "head" }, desk, surface, { onStart: () => undefined, onShift: () => undefined, onDone: () => undefined });
    grip.begin();
    await fromElsewhere(desk, ({ sections }) => ({ sections: [clip(20), ...sections.slice(1)] }));
    grip.move({ point: { x: 10, y: 5, touch: false }, frames: 10, free: true, scale: 1 });
    expect(desk.edit?.sections[0]).toMatchObject({ in: 10, frames: 10 });
    grip.end(true);
    expect(desk.cut?.data.sections[0]).toMatchObject({ in: 10, frames: 10 });
  });

  it("keeps what they did while a fader was on the move", async () => {
    const desk = sit();
    await settled(store);
    desk.nudge("Set the music level", (edit) => setLevel(edit, "music", -6));
    await onTitle(desk, "From the crew");
    desk.flush();
    expect(title(desk).text.title).toBe("From the crew");
    expect(desk.cut?.data.mix.tracks.at(-1)).toMatchObject({ id: "score", gainDb: -6 });
  });

  it("keeps a shot that was taken out while he held it", async () => {
    const desk = sit();
    await settled(store);
    const drag = (edit: Edit) => trimToLength(edit, id, "tail", 28);
    const id = firstId(desk);
    desk.preview(drag);
    await fromElsewhere(desk, (data) => ({ sections: data.sections.slice(1), captions: [] }));
    desk.commit("Trim a shot", drag);
    // He had the shot in his hand, so it stays, as short as he made it.
    expect(lengths(desk)).toEqual([28, 48]);
  });

  it("keeps both when his edits crossed theirs on the way to the studio", async () => {
    const desk = sit();
    await settled(store);
    const { id } = title(desk);
    // Both are made before either has heard of the other.
    const elsewhere = onTitle(desk, "From the iPad");
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    desk.commit("Set the music level", (edit) => setLevel(edit, "music", -6));
    await elsewhere;
    await settled(store);
    const data = inStudio(desk.cut?.id);
    expect(data.sections.map(({ frames }) => frames)).toEqual([28, 48]);
    expect(data.sections.at(-1)).toMatchObject({ id, text: { title: "From the iPad" } });
    expect(data.mix.tracks.at(-1)).toMatchObject({ gainDb: -6 });
    expect(store.lostEdits()).toEqual([]);
    expect(store.notice).toBeNull();
  });

  it("lets his words win, says what they went over, and undo brings that back", async () => {
    const desk = sit();
    await settled(store);
    desk.type(asSeen(desk, "title", "Al Dente"), "title", "Say it");
    desk.type(asSeen(desk, "subtitle", ""), "subtitle", "Then eat");
    await onTitle(desk, "Sing it");
    desk.flush();
    expect(title(desk).text).toEqual({ title: "Say it", subtitle: "Then eat" });
    expect(store.notice?.text).toBe("Your “Say it” replaced “Sing it”, which was just written somewhere else. Undo brings it back.");
    await settled(store);
    store.undo();
    expect(title(desk).text).toEqual({ title: "Sing it" });
    await settled(store);
    expect(inStudio(desk.cut?.id).sections.at(-1)).toMatchObject({ text: { title: "Sing it" } });
  });

  it("says so when his next letter goes over words he has not seen", async () => {
    const desk = sit();
    await settled(store);
    // His first words are saved. Theirs arrive while the caret is still in his.
    desk.type(asSeen(desk, "title", "Al Dente"), "title", "Say it");
    desk.flush();
    await settled(store);
    await onTitle(desk, "Sing it");
    expect(store.notice).toBeNull();
    desk.type(asSeen(desk, "title", "Say it"), "title", "Say it o");
    desk.flush();
    expect(title(desk).text.title).toBe("Say it o");
    expect(store.notice?.text).toContain("“Sing it”");
  });

  it("keeps a card that was taken out while he wrote on it", async () => {
    const desk = sit();
    await settled(store);
    const { id } = title(desk);
    desk.type(asSeen(desk, "title", "Al Dente"), "title", "Say it once");
    await fromElsewhere(desk, (data) => ({ sections: data.sections.slice(0, 1) }));
    desk.flush();
    expect(lengths(desk)).toEqual([48, 48]);
    expect(title(desk)).toMatchObject({ id, text: { title: "Say it once" } });
  });

  it("does not bring back an edit he undid while it was on its way", async () => {
    const desk = sit();
    await settled(store);
    const elsewhere = onTitle(desk, "Sing it");
    const shot = firstId(desk);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, shot, "tail", 28));
    desk.commit("Set the music level", (edit) => setLevel(edit, "music", -6));
    store.undo();
    await elsewhere;
    await settled(store);
    expect(lengths(desk)).toEqual([28, 48]);
    expect(title(desk).text.title).toBe("Sing it");
    expect(desk.cut?.data.mix.tracks.at(-1)).not.toMatchObject({ gainDb: -6 });
    expect(store.lostEdits()).toEqual([]);
  });

  it("keeps a caption through a crash and beside another device, and undo brings theirs back", async () => {
    const desk = sit();
    await settled(store);
    const [first] = desk.cut?.data.captions ?? [];
    if (!first) throw new Error("The cut has no captions.");
    const id = desk.cut?.id ?? "";
    const text = () => desk.cut?.data.captions?.map((each) => each.text);
    desk.rewordCaption(first, "Not yet.");
    expect(desk.edit?.captions?.[0]).toMatchObject({ id: first.id, text: "Not yet." });
    // It is kept before it is saved.
    expect(store.typed.on(id)).toMatchObject([{ words: "Not yet.", before: first.text }]);
    expect(text()).toEqual([first.text]);
    await fromElsewhere(desk, ({ captions = [], mix }) => ({ captions: captions.map((each) => ({ ...each, text: "Almost." })), mix: { ...mix, duckDb: -30 } }));
    expect(desk.edit?.captions?.[0]?.text).toBe("Not yet.");
    desk.flush();
    expect(store.typed.on(id)).toEqual([]);
    expect(store.notice?.text).toContain("Your “Not yet.” replaced “Almost.”");
    await settled(store);
    expect(inStudio(id)).toMatchObject({ captions: [{ text: "Not yet." }], mix: { duckDb: -30 } });
    store.undo();
    expect(text()).toEqual(["Almost."]);
  });

  it("puts a caption from before a crash back, and waits when the caption is gone", async () => {
    const id = makeCut(store, film) ?? "";
    const caption = store.get("cut", id)?.data.captions?.[0];
    if (!caption) throw new Error("The cut has no captions.");
    store.typed.keep({ cutId: id, slot: `caption/${caption.id}`, words: "It is nearly ready", before: caption.text, says: caption.text });
    store.typed.keep({ cutId: id, slot: "caption/gone", words: "Nobody has this one", before: "", says: undefined });
    const desk = sit(id);
    await vi.waitFor(() => expect(desk.cut?.data.captions?.map(({ text }) => text)).toEqual(["It is nearly ready"]));
    expect(store.typed.on(id)).toMatchObject([{ words: "Nobody has this one" }]);
  });

  it("takes back a saved edit after another device went on, and does it again", async () => {
    const desk = sit();
    await settled(store);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await settled(store);
    await onTitle(desk, "From the iPad");
    const both = (length: number) => ({ sections: [{ frames: length }, { text: { title: "From the iPad" } }] });
    expect(store.undo()?.label).toBe("Trim a shot");
    // At once, and not only when the studio has answered.
    expect(desk.cut?.data).toMatchObject(both(48));
    await settled(store);
    expect(inStudio(desk.cut?.id)).toMatchObject(both(48));
    expect(store.notice).toBeNull();
    await fromElsewhere(desk, ({ mix }) => ({ mix: { ...mix, duckDb: -30 } }));
    store.redo();
    expect(desk.cut?.data).toMatchObject({ ...both(28), mix: { duckDb: -30 } });
    await settled(store);
    expect(inStudio(desk.cut?.id)).toMatchObject({ ...both(28), mix: { duckDb: -30 } });
    store.undo();
    await settled(store);
    expect(inStudio(desk.cut?.id)).toMatchObject({ ...both(48), mix: { duckDb: -30 } });
  });

  it("takes back two edits in a row, also when the app closes before the studio has answered", async () => {
    const desk = sit();
    const id = desk.cut?.id;
    await settled(store);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await settled(store);
    desk.change("Turn the music down", (edit) => setLevel(edit, "music", -6));
    await settled(store);
    await onTitle(desk, "From the iPad");
    studio.isDown = true;
    store.undo();
    store.undo();
    const undone = { sections: [{ frames: 48 }, { text: { title: "From the iPad" } }] };
    expect(desk.cut?.data).toMatchObject(undone);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await store.saved();
    leave();
    store.close();
    store = await reload();
    expect(store.get("cut", id)?.data).toMatchObject(undone);
    studio.isDown = false;
    window.dispatchEvent(new Event("online"));
    await settled(store);
    expect(inStudio(id)).toMatchObject(undone);
    expect(JSON.stringify(inStudio(id).mix)).not.toContain("-6");
    expect(store.lostEdits()).toEqual([]);
  });

  it("keeps the newer words on a card that another device brought back after he took it out", async () => {
    const desk = sit();
    const id = desk.cut?.id;
    await settled(store);
    const card = title(desk);
    desk.commit("Take a shot out", (edit) => remove(edit, card.id));
    await settled(store);
    await fromElsewhere(desk, ({ sections }) => ({ sections: [...sections, { ...card, text: { title: "Written since" } }] }));
    store.undo();
    await settled(store);
    expect(inStudio(id).sections.map((section) => section.type === "card" && section.text.title)).toEqual([undefined, "Written since"]);
    expect(title(desk).text.title).toBe("Written since");
    expect(store.notice?.text).toContain("undo left it alone");
  });

  it("leaves a finished film finished when the undo changes nothing in it", async () => {
    const desk = sit();
    const id = desk.cut?.id;
    await settled(store);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await settled(store);
    // Another device trimmed the same shot and rendered it.
    await fromElsewhere(desk, ({ sections }) => ({ sections: sections.map((section, index) => (index === 0 ? { ...section, frames: 20 } : section)) }));
    await fromElsewhere(desk, () => ({ status: "ready", renderAssetId: "film" }));
    store.undo();
    await settled(store);
    expect(inStudio(id)).toMatchObject({ status: "ready", renderAssetId: "film", sections: [{ frames: 20 }, {}] });
    expect(store.notice?.text).toContain("undo left it alone");
  });

  it("doesn't call a cut finished again when the undo makes one that nobody rendered", async () => {
    const desk = sit();
    const id = desk.cut?.id;
    await settled(store);
    await fromElsewhere(desk, () => ({ status: "ready", renderAssetId: "film" }));
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await settled(store);
    await onTitle(desk, "From the iPad");
    store.undo();
    await settled(store);
    expect(inStudio(id)).toMatchObject({ status: "draft", sections: [{ frames: 48 }, { text: { title: "From the iPad" } }] });
  });

  it("never takes newer words of another device back with his own", async () => {
    const desk = sit();
    await settled(store);
    desk.type(asSeen(desk, "title", "Al Dente"), "title", "Say it");
    desk.type(asSeen(desk, "subtitle", ""), "subtitle", "Then eat");
    desk.flush();
    await settled(store);
    await onTitle(desk, "Sing it");
    // Their card has no second line any more, so nothing of his is left to take back.
    store.undo();
    await settled(store);
    expect(inStudio(desk.cut?.id).sections.at(-1)).toMatchObject({ text: { title: "Sing it" } });
    expect(title(desk).text.title).toBe("Sing it");
    expect(store.notice?.text).toContain("undo left it alone");
    expect(store.nextRedo).toBeUndefined();
  });

  it("leaves an edit alone when the cut was approved since", async () => {
    const desk = sit();
    await settled(store);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await settled(store);
    const id = desk.cut?.id;
    await onTitle(desk, "From the iPad");
    await fromElsewhere(desk, () => ({ status: "approved" }));
    store.undo();
    await settled(store);
    expect(inStudio(id)).toMatchObject({ status: "approved", sections: [{ frames: 28 }, { text: { title: "From the iPad" } }] });
    expect(store.lostEdits()).toEqual([]);
    expect(lengths(desk)).toEqual([28, 48]);
  });

  it("puts words from before a crash over what the card says by now, and says so", async () => {
    const id = makeCut(store, film) ?? "";
    keep(id, "title", "Half a thou", "Before that");
    const desk = sit(id);
    await vi.waitFor(() => expect(title(desk).text.title).toBe("Half a thou"));
    expect(store.notice?.text).toContain("“Al Dente”");
    expect(store.typed.on(id)).toEqual([]);
  });

  it.each([["here", "draft"], ["on another device", "draft"], ["here", "approved"]] as const)("puts words from before a crash under newer ones, written %s in a cut that is %s, and undo has them", async (where, status) => {
    const id = makeCut(store, film) ?? "";
    await settled(store);
    const caption = store.get("cut", id)?.data.captions?.[0];
    if (!caption) throw new Error("The cut has no captions.");
    keep(id, "title", "Half a thou", "Al Dente");
    store.typed.keep({ cutId: id, slot: `caption/${caption.id}`, words: "Not", before: caption.text, says: caption.text });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const now = store.get("cut", id)?.data;
    const newer = {
      status,
      sections: now?.sections.map((each) => (each.type === "card" ? { ...each, text: { ...each.text, title: "The whole thought" } } : each)) ?? [],
      captions: now?.captions?.map((each) => ({ ...each, text: "Not yet, Marco." })) ?? [],
    };
    if (where === "here") store.change("Written again", (tx) => tx.patch("cut", id, newer));
    else await studio.write({ label: "Written again", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: newer }] });
    await vi.waitFor(() => expect(store.get("cut", id)?.data.captions?.[0]?.text).toBe("Not yet, Marco."));
    const desk = sit(id);
    await vi.waitFor(() => expect(store.notice?.text).toContain("is newer and stays"));
    // As it was, to the frame.
    expect(desk.cut?.data).toMatchObject({ sections: newer.sections, captions: newer.captions });
    expect(cutsOf(store, PROJECT)).toHaveLength(status === "approved" ? 2 : 1);
    expect(await store.typed.take(() => true)).toEqual([]);
    const seen: (string | undefined)[] = [];
    for (let step = 0; step < 3; step++) {
      store.undo();
      seen.push(title(desk).text.title, desk.cut?.data.captions?.[0]?.text);
    }
    expect(seen).toContain("Half a thou");
    expect(seen).toContain("Not");
  });

  describe.each([["an hour behind", -3_600_000], ["an hour ahead", 3_600_000]])("on a device whose clock is %s", (_clock, off) => {
    /** He types it here, by this device's clock. The studio goes on by its own. */
    const typeHere = (id: string, words: string) => {
      vi.setSystemTime(Date.now() + off);
      keep(id, "title", words, "Al Dente");
      vi.useRealTimers();
    };
    const write = async (id: string, change: (cut: DataOf<"cut">) => object) => {
      const cut = studio.entities.get(id);
      if (cut?.kind !== "cut") throw new Error("There is no such cut.");
      await studio.write({ label: "From elsewhere", ops: [{ op: "patch", id, baseRev: cut.rev, patch: { ...change(cut.data) } }] });
      await vi.waitFor(() => expect(store.get("cut", id)?.rev).toBe(cut.rev + 1));
    };
    const writeTitle = (id: string, words: string) => write(id, ({ sections }) => ({ sections: sections.map((each) => (each.type === "card" ? { ...each, text: { ...each.text, title: words } } : each)) }));

    it("his last words before a crash stay on top, whatever else changed in the cut since", async () => {
      const id = makeCut(store, film) ?? "";
      await settled(store);
      await writeTitle(id, "Theirs");
      typeHere(id, "His last words");
      await write(id, () => ({ name: "Another name" }));
      const desk = sit(id);
      await vi.waitFor(() => expect(title(desk).text.title).toBe("His last words"));
    });

    it("what was written after them stays, and undo has his", async () => {
      const id = makeCut(store, film) ?? "";
      await settled(store);
      typeHere(id, "Half a thou");
      await writeTitle(id, "The whole thought");
      const desk = sit(id);
      await vi.waitFor(() => expect(store.notice?.text).toContain("“The whole thought” is newer and stays"));
      expect(title(desk).text.title).toBe("The whole thought");
      store.undo();
      expect(title(desk).text.title).toBe("Half a thou");
    });
  });

  it.each(["draft", "approved"] as const)("ends with the newest words when two tabs left the same line of a cut that is %s, and undo has the others", async (status) => {
    const id = makeCut(store, film) ?? "";
    if (status === "approved") store.change("Approve", (tx) => tx.patch("cut", id, { status }));
    await settled(store);
    const other = await reload();
    keep(id, "title", "The older words", "Al Dente", other);
    await new Promise((resolve) => setTimeout(resolve, 5));
    keep(id, "title", "The newer words", "Al Dente");
    const desk = sit(id);
    await vi.waitFor(() => expect(title(desk).text.title).toBe("The newer words"));
    expect(cutsOf(store, PROJECT)).toHaveLength(status === "approved" ? 2 : 1);
    expect(store.notice?.text).toContain("“The older words”");
    // Nothing is left that could come back over them.
    expect(await store.typed.take(() => true)).toEqual([]);
    store.undo();
    expect(title(desk).text.title).toBe("The older words");
    other.close();
  });

  it.each(["draft", "approved"] as const)("goes by when each line was written, and not by tab, for a cut that is %s", async (status) => {
    const id = makeCut(store, film) ?? "";
    if (status === "approved") store.change("Approve", (tx) => tx.patch("cut", id, { status }));
    await settled(store);
    const other = await reload();
    const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    keep(id, "subtitle", "Then eat", "");
    await later();
    keep(id, "title", "The older title", "Al Dente", other);
    await later();
    keep(id, "title", "The newest title", "Al Dente");
    const desk = sit(id);
    await vi.waitFor(() => expect(title(desk).text).toEqual({ title: "The newest title", subtitle: "Then eat" }));
    expect(cutsOf(store, PROJECT)).toHaveLength(status === "approved" ? 2 : 1);
    expect(await store.typed.take(() => true)).toEqual([]);
    other.close();
  });

  it("puts a line back where he can read it when somebody gave the card a look without that line", async () => {
    const id = makeCut(store, film) ?? "";
    const card = store.get("cut", id)?.data.sections.at(-1);
    if (card?.type !== "card") throw new Error("The film ends on a card.");
    expect(slotsOf(card.template)).toContain("subtitle");
    keep(id, "subtitle", "Then eat", "");
    store.change("Another look", (tx) => tx.patch("cut", id, { sections: (store.get("cut", id)?.data.sections ?? []).map((each) => (each.id === card.id ? { ...card, template: "end", text: { title: "Al Dente" } } : each)) }));
    const desk = sit(id);
    await vi.waitFor(() => expect(title(desk).text.subtitle).toBe("Then eat"));
    expect(slotsOf(title(desk).template)).toContain("subtitle");
  });

  it("puts all words from before a crash into one new version of an approved cut", async () => {
    const id = makeCut(store, film) ?? "";
    store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" }));
    keep(id, "title", "Say it", "Al Dente");
    keep(id, "subtitle", "Then eat", "");
    // He goes on in the first line. What it said before he began doesn't change.
    keep(id, "title", "Say it now", "Say it");
    const desk = sit(id);
    await vi.waitFor(() => expect(cutsOf(store, PROJECT)).toHaveLength(2));
    expect(desk.cut?.data).toMatchObject({ name: "Cut 02", parentId: id });
    expect(title(desk).text).toEqual({ title: "Say it now", subtitle: "Then eat" });
    expect(store.notice?.text).toBe("Cut 01 is approved, so this is Cut 02.");
    expect(store.typed.on(id)).toEqual([]);
  });

  it("puts a worker's finished render and his edit together", async () => {
    const desk = sit();
    await settled(store);
    studio.isDown = true;
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await write(desk.cut?.id, () => ({ status: "ready", renderAssetId: "film" }));
    await write(desk.cut?.id, ({ mix }) => ({ mix: { ...mix, duckDb: -30 } }));
    await back();
    expect(inStudio(desk.cut?.id)).toMatchObject({ status: "draft", mix: { duckDb: -30 }, sections: [{ frames: 28 }, { frames: 48 }] });
    expect(store.lostEdits()).toEqual([]);
  });

  it("keeps his edit waiting when the cut was approved meanwhile", async () => {
    const desk = sit();
    await settled(store);
    studio.isDown = true;
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await write(desk.cut?.id, () => ({ status: "approved" }));
    studio.isDown = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    expect(inStudio(desk.cut?.id)).toMatchObject({ status: "approved", sections: [{ frames: 48 }, { frames: 48 }] });
    store.resolve(store.lostEdits()[0]?.changeId ?? "", "theirs");
  });

  it("keeps everything he did offline when he reloads before he is back", async () => {
    const desk = sit();
    await settled(store);
    const cutId = desk.cut?.id;
    const { id } = title(desk);
    studio.isDown = true;
    desk.change("Split a shot", (edit) => split(edit, 24));
    const half = desk.edit?.sections[1]?.id ?? "";
    desk.commit("Trim a shot", (edit) => trimToLength(edit, half, "tail", 14));
    desk.type(asSeen(desk, "title", "Al Dente"), "title", "Say it");
    desk.flush();
    await store.saved();
    await write(cutId, (data) => ({ sections: data.sections.map((section) => (section.id === id ? say("Sing it")(section) : section)), mix: { ...data.mix, duckDb: -30 } }));
    const again = await reopened(cutId);
    expect(again.cut?.data.sections.map(({ frames }) => frames)).toEqual([24, 14, 48]);
    await back();
    expect(inStudio(cutId)).toMatchObject({ mix: { duckDb: -30 }, sections: [{ frames: 24 }, { id: half, frames: 14 }, { id, text: { title: "Say it" } }] });
    expect(store.lostEdits()).toEqual([]);
    expect(store.notice?.text).toContain("“Sing it”");
    // Undo still knows each step, and what it went over.
    store.undo();
    expect(title(again).text.title).toBe("Sing it");
    store.undo();
    expect(lengths(again)).toEqual([24, 24, 48]);
    await settled(store);
    expect(inStudio(cutId)).toMatchObject({ mix: { duckDb: -30 }, sections: [{ frames: 24 }, { frames: 24 }, { text: { title: "Sing it" } }] });
  });

  it("plays a title from another device at once, while his own edit still waits", async () => {
    const desk = sit();
    await settled(store);
    // The studio refuses his edit, because theirs came first. Before it goes again, he looks at the picture.
    const send = store.api.send.bind(store.api);
    const opened: (() => void)[] = [];
    const gates = [0, 1].map((index) => new Promise<void>((resolve) => (opened[index] = resolve)));
    let asked = 0;
    vi.spyOn(store.api, "send").mockImplementation(async (change) => {
      await gates[asked++];
      return send(change);
    });
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await vi.waitFor(() => expect(asked).toBe(1));
    await write(desk.cut?.id, ({ sections }) => ({ sections: sections.map((section) => (section.id === title(desk).id ? say("From the iPad")(section) : section)) }));
    opened[0]?.();
    await vi.waitFor(() => expect(asked).toBe(2));
    expect(title(desk).text.title).toBe("From the iPad");
    expect(lengths(desk)).toEqual([28, 48]);
    expect(film.player.getState().film?.segments.at(-1)?.picture).toMatchObject({ text: { title: "From the iPad" } });
    opened[1]?.();
    await settled(store);
    vi.restoreAllMocks();
  });

  it.each(["a new cut", "a title"])("keeps what another device did to %s whose answer got lost", async (what) => {
    const id = what === "a title" ? (makeCut(store, film) ?? "") : "";
    if (id) await settled(store);
    studio.isMute = true;
    const cutId = id || (makeCut(store, film) ?? "");
    const desk = sit(cutId);
    const card = title(desk);
    if (id) {
      desk.type(asSeen(desk, "title", "Al Dente"), "title", "First");
      desk.flush();
    }
    await vi.waitFor(() => expect(studio.entities.get(cutId)?.rev).toBe(id ? 2 : 1));
    await write(cutId, ({ sections }) => ({ sections: sections.map((section) => (section.id === card.id ? say("From the iPad")(section) : section)) }));
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    await new Promise((resolve) => setTimeout(resolve, 60));
    studio.isMute = false;
    await back();
    expect(inStudio(cutId).sections).toMatchObject([{ frames: 28 }, { text: { title: "From the iPad" } }]);
    expect(store.notice?.text ?? "").not.toContain("replaced");
  });

  it("keeps the card he is typing on, when it got another style under his caret", async () => {
    const desk = sit();
    await settled(store);
    const seen = title(desk);
    await fromElsewhere(desk, ({ sections }) => ({ sections: sections.map((each) => (each.id === seen.id && each.type === "card" ? { ...each, template: "end", text: { title: "Al Dente", tagline: "Out now" } } : each)) }));
    desk.type(seen, "subtitle", "Then eat");
    desk.flush();
    expect(title(desk)).toMatchObject({ template: "title", text: { title: "Al Dente", subtitle: "Then eat" } });
    expect(title(desk).text).not.toHaveProperty("tagline");
    expect(store.notice?.text).toContain("“Out now”");
  });

  it("merges one change to two cuts, each with what happened to it", async () => {
    const [one, two] = [makeCut(store, film) ?? "", makeCut(store, film) ?? ""];
    const desk = sit(one);
    await settled(store);
    studio.isDown = true;
    store.change("Shorten both", (tx) => {
      for (const id of [one, two]) {
        const data = store.get("cut", id)?.data;
        if (data) tx.patch("cut", id, { sections: [...trimToLength(data, data.sections[0]?.id ?? "", "tail", 28).sections] });
      }
    });
    const retitled = ({ sections }: DataOf<"cut">) => ({ sections: sections.map(say("Theirs")) });
    await write(two, retitled);
    await back();
    expect(inStudio(one).sections).toMatchObject([{ frames: 28 }, { text: { title: "Al Dente" } }]);
    expect(inStudio(two).sections).toMatchObject([{ frames: 28 }, { text: { title: "Theirs" } }]);
    expect(desk.cut?.id).toBe(one);
  });

  it("keeps both new versions when two devices went on from one approved cut", async () => {
    const desk = sit();
    const old = desk.cut?.id ?? "";
    store.change("Approve", (tx) => tx.patch("cut", old, { status: "approved" }));
    await settled(store);
    studio.isDown = true;
    desk.commit("Trim a shot", (edit) => trimToLength(edit, firstId(desk), "tail", 28));
    const own = desk.cut?.id ?? "";
    const shot = firstId(desk);
    desk.commit("Trim a shot", (edit) => trimToLength(edit, shot, "tail", 20));
    expect(own).not.toBe(old);
    const project = studio.entities.get(PROJECT);
    const data = { ...inStudio(old), status: "draft", name: "Cut 02", number: 2, parentId: old };
    await studio.write({ label: "Theirs", ops: [{ op: "create", kind: "cut", id: "other", projectId: PROJECT, data }, { op: "patch", id: PROJECT, baseRev: project?.rev ?? 0, patch: { mainCutId: "other" } }] });
    await back();
    expect(inStudio("other")).toBeDefined();
    expect(inStudio(own).sections.map(({ frames }) => frames)).toEqual([20, 48]);
    expect(studio.entities.get(PROJECT)?.data).toMatchObject({ mainCutId: own });
    expect(store.lostEdits()).toEqual([]);
  });

  const inStudio = (id = "") => studio.entities.get(id)?.data as DataOf<"cut">;
  /** The other device is online while this one is not. */
  const write = async (id: string | undefined, change: (data: DataOf<"cut">) => Partial<DataOf<"cut">>) =>
    studio.write({ label: "Change it elsewhere", ops: [{ op: "patch", id: id ?? "", baseRev: studio.entities.get(id ?? "")?.rev ?? 0, patch: change(inStudio(id)) }] });
  const back = async () => {
    studio.isDown = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  };
  const reopened = async (cutId: string | undefined): Promise<Desk> => {
    leave();
    film.dispose();
    store.close();
    store = await reload();
    film = new ProjectFilm(store, PROJECT);
    return sit(cutId);
  };
});

async function fromElsewhere(desk: Desk, change: (data: DataOf<"cut">) => Partial<DataOf<"cut">>): Promise<void> {
  const cut = studio.entities.get(desk.cut?.id ?? "");
  if (cut?.kind !== "cut") throw new Error("The studio has no such cut.");
  await studio.write({ label: "Change it elsewhere", ops: [{ op: "patch", id: cut.id, baseRev: cut.rev, patch: change(cut.data) }] });
  const { rev } = studio.entities.get(cut.id) ?? cut;
  await vi.waitFor(() => expect(store.get("cut", cut.id)?.rev).toBeGreaterThanOrEqual(rev));
}
