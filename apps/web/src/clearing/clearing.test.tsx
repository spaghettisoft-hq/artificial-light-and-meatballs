import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DataOf, ExportProblem } from "../protocol";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { Question } from "./Question";
import { openInKit, sortOpen } from "./sort";

let store: Store;
let studio: FakeStudio;

const file = (name: string, over: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({
  sha256: name, name, mime: "image/png", bytes: 1, media: "image", rights: "unknown", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...over,
});
const person = (name: string, over: Partial<DataOf<"character">> = {}): DataOf<"character"> => ({
  name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "parodyPending", ...over,
});
const kit: DataOf<"brand"> = { name: "Whistle-Stop", version: 1, logoAssetIds: ["logo"], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [{ assetId: "end" }], sonicAssetIds: ["sting"], castIds: ["bruno", "percy"] };
const FILES: Record<string, DataOf<"asset">> = {
  logo: file("logo.svg", { sourceUrl: "https://whistle-stop.example" }),
  end: file("end.mp4", { media: "video" }),
  sting: file("sting.wav", { media: "audio" }),
  puppet: file("Bruno puppet.png"),
  still: file("still 4.png", { origin: "import", sourceUrl: "https://studio.local:4398/x" }),
  drawn: file("drawing.png", { origin: "generated", rightsNote: "Made with gpt-image, 2026-12-23." }),
  veo: file("clip.mp4", { media: "video", origin: "generated", rightsNote: "Made with Veo on Flash, 2026-12-23. Nobody has confirmed that its terms allow a commercial." }),
  bebas: file("Bebas.woff2", { media: "document", mime: "font/woff2" }),
  song: file("Song.wav", { media: "audio", tags: ["score"] }),
  groove: file("Groove.wav", { media: "audio" }),
  temp: file("Audition.wav", { media: "audio", rights: "temp" }),
  stock: file("street.jpg", { sourceUrl: "https://www.pexels.com/photo/1" }),
  mine: file("IMG_1.jpg"),
  blocked: file("no.jpg", { rights: "blocked" }),
};
const problems: ExportProblem[] = [
  ...["bruno", "percy", "musk"].map((id) => ({ code: "parody_unsigned", message: `${id} is a parody nobody has signed off.`, kind: "character", id })),
  ...Object.entries(FILES).map(([id, { rights }]) => ({ code: `rights_${rights}`, message: `“${id}” is ${rights}.`, kind: "asset", id })),
];
const dataOf = (id: string) => studio.entities.get(id)?.data;

beforeEach(async () => {
  ({ store, studio } = await openFilm([{ id: "s1", title: "Kitchen" }]));
  await studio.write({ label: "Seed", ops: [
    ...Object.entries(FILES).map(([id, data]) => ({ op: "create" as const, kind: "asset", id, projectId: null, data })),
    { op: "create", kind: "brand", id: "kit", projectId: null, data: kit },
    { op: "create", kind: "character", id: "bruno", projectId: null, data: person("Bruno", { referenceAssetIds: ["puppet"] }) },
    { op: "create", kind: "character", id: "percy", projectId: null, data: person("Percy", { stage: "approved" }) },
    { op: "create", kind: "character", id: "musk", projectId: null, data: person("Elon Musk") },
  ] });
  await act(async () => { while (!store.get("character", "musk")) await new Promise((resolve) => setTimeout(resolve, 5)); });
});
afterEach(async () => { cleanup(); await settled(store); store.close(); });

const ask = (own = problems) => render(<StoreProvider store={store}><Question title="Before everyone sees it" problems={own} music={new Set(["groove"])} /></StoreProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("what waits for his word", () => {
  it("knows what is ours, what is a friend's, and what comes from somebody else", () => {
    const { friends, ours, sources, parodies, stuck } = sortOpen(problems, store, { music: new Set(["groove"]) });
    expect(friends.map(({ id }) => id)).toEqual(["bruno", "percy"]);
    // Somebody who is only in the library is never passed off as a friend.
    expect(parodies.map(({ id }) => id)).toEqual(["musk"]);
    expect(ours.map(({ id }) => id)).toEqual(["logo", "end", "sting", "puppet", "still", "drawn"]);
    expect(sources.map(({ title, files }) => [title, files.map(({ id }) => id)])).toEqual([
      ["Made with Veo on Flash, whose terms nobody has checked", ["veo"]],
      ["Type", ["bebas"]],
      ["Music", ["song", "groove"]],
      ["A temporary sound", ["temp"]],
      ["From pexels.com", ["stock"]],
      ["Files you added", ["mine"]],
    ]);
    expect(stuck.map(({ id }) => id)).toEqual(["blocked"]);
  });

  it("takes one press for all that is ours, writes it on the files and the people, and undoes in one step", async () => {
    ask();
    screen.getByText("Bruno and Percy are friends’ characters, and they said yes.");
    screen.getByText("4 pictures, 1 clip and 1 sound made for us.");
    press("All of this is ours, use it");
    await settled(store);
    expect(["logo", "end", "sting", "puppet", "still", "drawn"].map((id) => (dataOf(id) as DataOf<"asset">).rights)).toEqual(Array(6).fill("cleared"));
    expect((dataOf("drawn") as DataOf<"asset">).rightsNote).toMatch(/^Made with gpt-image, 2026-12-23\.\nThe director said on \d{4}-\d\d-\d\d: this is ours\.$/);
    expect(["bruno", "percy", "musk"].map((id) => (dataOf(id) as DataOf<"character">).likeness)).toEqual(["consented", "consented", "parodyPending"]);
    for (const id of ["veo", "bebas", "song", "temp", "stock", "mine"]) expect((dataOf(id) as DataOf<"asset">).rights, id).not.toBe("cleared");
    act(() => void store.undo());
    await settled(store);
    expect([(dataOf("logo") as DataOf<"asset">).rights, (dataOf("bruno") as DataOf<"character">).likeness]).toEqual(["unknown", "parodyPending"]);
  });

  it("leaves out what he takes out, and asks about that by itself", async () => {
    const own = problems.filter(({ id }) => ["percy", "bruno", "logo", "still"].includes(id ?? ""));
    const { rerender } = ask(own);
    fireEvent.click(screen.getByRole("checkbox", { name: "Percy" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "still 4.png" }));
    screen.getByText("Bruno is a friend’s character, and they said yes.");
    press("The rest is ours, use it");
    await settled(store);
    expect(["logo", "still"].map((id) => (dataOf(id) as DataOf<"asset">).rights)).toEqual(["cleared", "unknown"]);
    expect((dataOf("percy") as DataOf<"character">).likeness).toBe("parodyPending");
    rerender(<StoreProvider store={store}><Question title="Before everyone sees it" problems={own.filter(({ id }) => id === "percy" || id === "still")} /></StoreProvider>);
    screen.getByText("What you left out");
    press("Sign off Percy");
    await settled(store);
    expect((dataOf("percy") as DataOf<"character">).likeness).toBe("parodySigned");
  });

  it("asks about what he left out while something else is still open", () => {
    ask(problems.filter(({ id }) => ["still", "song", "blocked"].includes(id ?? "")));
    fireEvent.click(screen.getByRole("checkbox", { name: "still 4.png" }));
    screen.getByText("What you left out");
    expect(screen.getAllByRole("button", { name: "We may use it" })).toHaveLength(2);
  });

  it("puts a friend in the cast with the same press, and undoes that in one step", async () => {
    await studio.write({ label: "Pin", ops: [
      { op: "patch", id: "kit", baseRev: studio.entities.get("kit")?.rev ?? 0, patch: { castIds: ["bruno"] } },
      { op: "create", kind: "project", id: "film", projectId: null, data: { ...(studio.entities.get(PROJECT)?.data ?? {}), title: "Pinned", brandId: "kit" } },
    ] });
    await act(async () => { while (store.get("brand", "kit")?.data.castIds?.length !== 1 || !store.get("project", "film")) await new Promise((resolve) => setTimeout(resolve, 5)); });
    const workspace = store.get("brand", "kit");
    render(<StoreProvider store={store}><Question title="Before everyone sees it" problems={problems.filter(({ id }) => id === "percy")} {...(workspace && { workspace })} /></StoreProvider>);
    press("They said yes, and they’re in Whistle-Stop’s cast");
    await settled(store);
    expect((dataOf("percy") as DataOf<"character">).likeness).toBe("consented");
    // A film is made with this version, so the cast grows in the next one.
    const next = () => store.list("brand").filter(({ data }) => data.version === 2);
    expect(next().map(({ data }) => [data.previousId, data.castIds])).toEqual([["kit", ["bruno", "percy"]]]);
    expect(store.get("brand", "kit")?.data.castIds).toEqual(["bruno"]);
    act(() => void store.undo());
    await settled(store);
    expect([next().length, (dataOf("percy") as DataOf<"character">).likeness]).toEqual([0, "parodyPending"]);
  });

  it("asks once for each source from outside", async () => {
    ask(problems.filter(({ id }) => id === "song" || id === "groove"));
    press("We may use them");
    await settled(store);
    expect(["song", "groove"].map((id) => (dataOf(id) as DataOf<"asset">).rights)).toEqual(["cleared", "cleared"]);
  });

  it("is the same question on the workspace's page, for its own files and people", () => {
    const open = openInKit(store, kit);
    expect(open.map(({ id }) => id)).toEqual(["bruno", "percy", "logo", "sting", "end", "puppet"]);
    expect(sortOpen(open, store)).toMatchObject({ friends: [{ id: "bruno" }, { id: "percy" }], sources: [], parodies: [] });
  });
});
