import assert from "node:assert/strict";
import { it } from "node:test";
import { withClosing } from "../src/writers/closing.ts";
import type { WrittenScene } from "../src/writers/script.ts";

type Beat = [speaker: string, line: string, action?: string];
const scene = (who: string[], ...beats: Beat[]): WrittenScene => ({
  title: "Porch", action: `${who.join(" and ")} on the porch.`, sound: "Crickets.", place: "Porch", camera: "Medium, holding still.", who,
  beats: beats.map(([speaker, line, action = ""]) => ({ speaker, line, action, pause: 0, seconds: 0 })),
});
/** Each scene as its lines, and whether it is a card. */
const shown = (scenes: readonly WrittenScene[]) => withClosing(scenes).map(({ camera, who, beats }) => [camera === "" && who.length === 0 ? "card" : "played", ...beats.map(({ line, action }) => line || action)]);

it("gives the last words of a film a scene of their own", () => {
  // How the script for "Grandma" ended.
  const grandma = scene(["Grandma"], ["Grandma", "I still have your boat."], ["", "", "SOUND: App send sound (\"over\")"], ["On screen", "Love you. Can't talk."], ["On screen", "Whistle-Stop"]);
  assert.deepEqual(shown([scene(["Grandma"], ["Grandma", "Hello."]), grandma]), [
    ["played", "Hello."], ["played", "I still have your boat.", "SOUND: App send sound (\"over\")"], ["card", "Love you. Can't talk.", "Whistle-Stop"],
  ]);
  const [, played, card] = withClosing([scene([], ["", "", "Rain."]), grandma]);
  assert.deepEqual([played?.title, played?.sound, played?.camera, card?.title, card?.action, card?.sound, card?.place], ["Porch", "Crickets.", "Medium, holding still.", "End card", "", "", ""]);
});

it("takes the voice that is over the words along, and the sound after them", () => {
  const end = scene(["Grandma"], ["Grandma", "Bye."], ["Sloane", "Send a video."], ["On screen", "Send a video."], ["Sloane", "Whistle-Stop."], ["", "", "SOUND: over"]);
  assert.deepEqual(shown([end]), [["played", "Bye."], ["card", "Send a video.", "Send a video.", "Whistle-Stop.", "SOUND: over"]]);
  // Somebody whom another scene shows isn't a voice, though nobody sees them here. A direction says what is to be seen meanwhile.
  assert.deepEqual(shown([scene(["Hollis"], ["Hollis", "Hi."]), scene(["Grandma"], ["Hollis", "Love you."], ["On screen", "Whistle-Stop"])]).slice(1), [["played", "Love you."], ["card", "Whistle-Stop"]]);
  assert.deepEqual(shown([scene(["Grandma"], ["Sloane", "So much is fake.", "Both laughing."], ["Sloane", "Be yourself."], ["On screen", "Whistle-Stop"])]), [["played", "So much is fake."], ["card", "Be yourself.", "Whistle-Stop"]]);
  // All of it is a voice, so the picture keeps it and only the words go.
  assert.deepEqual(shown([scene([], ["Sloane", "So much is fake."], ["On screen", "Whistle-Stop"])]), [["played", "So much is fake."], ["card", "Whistle-Stop"]]);
});

it("leaves every other ending as it is", () => {
  const same = (one: WrittenScene) => assert.deepEqual(withClosing([one]), [one]);
  same(scene(["Grandma"], ["Grandma", "Bye."]));
  same(scene(["Grandma"], ["Grandma", "Bye."], ["", "", "SOUND: over"]));
  same(scene(["Grandma"], ["On screen", "Whistle-Stop"], ["Grandma", "Bye."]));
  same(scene(["Grandma"], ["Grandma", "Look."], ["On screen", "CLOSED", "On the sign at the door."]));
  same({ ...scene([], ["On screen", "Whistle-Stop"]), action: "", place: "", camera: "" });
  same(scene([], ["On screen", "So close.", "On her phone."]));
  assert.deepEqual(withClosing([]), []);
  // Alone already, and it begins with a voice or a sound.
  const alone = { ...scene([], ["", "", "SOUND: a bell"], ["Sloane", "Send a video."], ["On screen", "Send a video."], ["On screen", "Whistle-Stop"], ["", "", "SOUND: over"]), action: "", place: "", camera: "" };
  same(alone);
  assert.deepEqual(shown([{ ...alone, action: "White words on black.", camera: "Straight on." }]), [["card", "SOUND: a bell", "Send a video.", "Send a video.", "Whistle-Stop", "SOUND: over"]]);
  // A card with a camera would be drawn.
  assert.deepEqual(shown([{ ...scene([], ["On screen", "Whistle-Stop"]), action: "White words on black.", camera: "Straight on, holding still." }]), [["card", "Whistle-Stop"]]);
});

it("ends the other ways of that scene there too, so nothing comes twice", () => {
  const line = (id: string, speaker: string, text: string) => ({ id, speaker, text });
  const way = (place: "instead" | "after", ...lines: ReturnType<typeof line>[]) => ({ id: place, by: "google", what: "Another", place, action: "", lines });
  const end: WrittenScene = { ...scene(["Grandma"], ["Grandma", "Bye."], ["On screen", "Whistle-Stop"]), way: { id: "up", by: "editor", pitchId: "p" }, ways: [way("instead", line("a", "Grandma", "Call me."), line("b", "On screen", "Whistle-Stop")), way("after", line("c", "Grandma", "Still here."))] };
  const [played, card] = withClosing([end]);
  assert.deepEqual(played?.ways?.map(({ lines }) => lines.map(({ text }) => text)), [["Call me."], ["Still here."]]);
  assert.deepEqual([card?.ways, card?.way], [undefined, undefined]);
  // A way that is only other words on the card goes with the card.
  const seen = { ...way("instead", line("b", "On screen", "Over.")), action: "Grandma waves.", camera: "Close." };
  const [scene1, card1] = withClosing([{ ...end, ways: [seen] }]);
  assert.deepEqual([scene1?.ways, scene1?.way, card1?.ways, card1?.way?.id], [undefined, undefined, [way("instead", line("b", "On screen", "Over."))], "up"], "Without the picture of the played scene, or taking it would draw the card.");
});
