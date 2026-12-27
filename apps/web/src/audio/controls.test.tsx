import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Controls } from "../../../../engines/audio/manifest.ts";
import good from "../../../../fixtures/engine/good.json" with { type: "json" };
import { engineInputs } from "../protocol";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { ModelControls } from "./ModelControls";
import { forLine, forModel, keepFor, NOTHING_SET, type Setting, whatIsMissing } from "./values";

let store: Store;
let studio: FakeStudio;
let setting: Setting;

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  ({ store, studio } = await openFilm([]));
  setting = NOTHING_SET;
});
afterEach(() => {
  cleanup();
  store.close();
});

function Shown({ controls }: { controls: Controls }) {
  const [now, setNow] = useState(NOTHING_SET);
  setting = now;
  return <ModelControls controls={controls} setting={now} onChange={setNow} projectId={PROJECT} />;
}
const show = (controls: Controls) => render(<StoreProvider store={store}><Shown controls={controls} /></StoreProvider>);

/** A model that nobody here has ever heard of. */
const NEW: Controls = {
  swing: { type: "number", title: "Swing", minimum: 0, maximum: 1, multipleOf: 0.25 },
  era: { type: "string", title: "Era", enum: ["baroque", "disco"] },
  story: { type: "string", title: "Story", format: "multiline", maxLength: 40 },
  bars: { type: "integer", title: "Bars", minimum: 0, maximum: 4_000_000 },
  isLive: { type: "boolean", title: "Live" },
  players: { type: "array", title: "Players", items: { type: "string", enum: ["tuba", "kazoo", "harp"] }, maxItems: 2 },
  names: { type: "array", title: "Names", items: { type: "string" } },
};

it("draws whatever a model says can be set about it, and sends only what he touched", async () => {
  show(NEW);
  expect(forModel(setting)).toEqual({});
  await userEvent.click(screen.getByRole("button", { name: "disco" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Story" }), "Rain");
  await userEvent.type(screen.getByRole("spinbutton", { name: "Bars" }), "32");
  await userEvent.click(screen.getByRole("checkbox", { name: /Live/ }));
  const players = within(screen.getByRole("group", { name: "Players" }));
  await userEvent.click(players.getByRole("button", { name: "tuba" }));
  await userEvent.click(players.getByRole("button", { name: "harp" }));
  expect(players.getByRole<HTMLButtonElement>("button", { name: "kazoo" }).disabled, "Two are the most.").toBe(true);
  await userEvent.type(screen.getByRole("textbox", { name: "Names" }), "Ann, Bo,");
  const controls = { era: "disco", story: "Rain", bars: 32, isLive: true, players: ["tuba", "harp"], names: ["Ann", "Bo"] };
  expect(forModel(setting)).toEqual({ controls });
  expect(whatIsMissing(setting, NEW)).toBeUndefined();
  expect(engineInputs.audio.safeParse({ does: "music", prompt: "A march", ...forModel(setting) }).success).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("slider", { name: "Swing" }).getAttribute("aria-valuetext")).toBe("Any");
  // A word that is pressed again is nobody's choice any more.
  await userEvent.click(screen.getByRole("button", { name: "disco" }));
  expect(setting.values).not.toHaveProperty("era");
});

it("draws the controls of every model in the fixtures", () => {
  for (const { controls } of good.audioModels) {
    const { unmount } = show(controls as Controls);
    for (const { title } of Object.values(controls)) expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    unmount();
  }
});

it("asks for a yes about each recording, and nothing goes out without it", async () => {
  const one = studio.addMedia("Ann.wav", "audio/wav", "a", { sha256: "a", projectId: PROJECT });
  const other = studio.addMedia("Bo.wav", "audio/wav", "b", { sha256: "b", projectId: PROJECT });
  await studio.write({ label: "Add", ops: [{ op: "patch", id: one, baseRev: 1, patch: { durationMs: 1000 } }, { op: "patch", id: other, baseRev: 1, patch: { durationMs: 1000 } }] });
  await waitFor(() => expect(store.get("asset", other)).toBeTruthy());
  const controls: Controls = { referenceAudio: { type: "string", format: "asset", title: "Sounds like" } };
  show(controls);
  expect(screen.queryByRole("checkbox")).toBeNull();
  const pick = async (name: string) => {
    await userEvent.click(screen.getByRole("button", { name: /Pick a recording|^Ann$|^Bo$/ }));
    await userEvent.click(await screen.findByTitle(`${name}.wav`));
  };
  await pick("Ann");
  const yes = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /agreed that I copy their voice/ });
  expect(yes().checked).toBe(false);
  expect(whatIsMissing(setting, controls)).toMatch(/agreed/);
  // Even if somebody asked for it like this, it says nothing about a yes, and the studio refuses that.
  expect(forModel(setting)).toEqual({ controls: { referenceAudio: one } });
  expect(yes().dataset.final, "Only his own finger says so.").toBe("");
  await userEvent.click(yes());
  expect(whatIsMissing(setting, controls)).toBeUndefined();
  expect(forModel(setting)).toEqual({ controls: { referenceAudio: one }, consentVerified: true });
  expect(forLine(setting)).toEqual({ referenceAudio: one, consentVerified: true });

  await pick("Bo");
  expect(yes().checked, "A yes is about one recording.").toBe(false);
  await userEvent.click(yes());
  await userEvent.click(screen.getByRole("button", { name: "Take Bo off" }));
  expect(setting).toEqual(NOTHING_SET);
});

it("keeps what another model can do too, and gives a line its own words", () => {
  const was: Setting = { values: { emotion: "sad", guidance: 3, referenceAudio: "x" }, hasConsent: true };
  const next = keepFor(was, { emotion: { type: "string", title: "Emotion", enum: ["sad"] }, guidance: { type: "number", title: "Closeness", maximum: 2 } });
  expect(next).toEqual({ values: { emotion: "sad" }, hasConsent: false });
  expect(forLine({ values: { emotion: "sad", guidance: 3, tags: ["sigh"] }, hasConsent: false })).toEqual({ emotion: "sad", tags: ["sigh"], controls: { guidance: 3 } });
});
