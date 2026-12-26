import assert from "node:assert/strict";
import { it } from "node:test";
import { kitOfCampaign } from "../../web/src/kit/kit-of.ts";
import { type DataOf, type Entity, type EntityOf, type Kind } from "../../web/src/protocol/index.ts";
import { kit } from "../src/jobs/kit.ts";
import { type Answer, draftForBrand } from "../src/kits/draft.ts";
import { describeMaterial, type Material } from "../src/kits/material.ts";
import { Reading } from "../src/reading.ts";
import { Snapshot } from "../src/snapshot.ts";
import { briefFor, describeBrand, kitFor } from "../src/writers/brief.ts";
import { strayRoles } from "../src/writers/roles.ts";
import { checkSwearing } from "../src/writers/swearing.ts";

const one = <K extends Kind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = null): Entity => ({ id, kind, projectId, rev: 1, data, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" } }) as unknown as Entity;
const project: DataOf<"project"> = { type: "commercial", title: "Porch", idea: "Two neighbors argue about a hedge.", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false, brandId: "kit" };
const brand: DataOf<"brand"> = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "Dry.", look: "Wool felt.", claims: [], bannedWords: ["viral"], endCards: [{ text: "Love you. Can’t talk." }], sonicAssetIds: [], tone: { rating: "PG-13", swearing: "bleeped" }, serious: "When somebody says they miss somebody." };
const person = (name: string, likeness: DataOf<"character">["likeness"] = "fictional"): DataOf<"character"> => ({ name, description: `${name} is here.`, notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness });
const film = (more: Partial<DataOf<"project">>, ...others: Entity[]): Snapshot => new Snapshot("film", [one("project", "film", { ...project, ...more }), one("brand", "kit", brand), ...others]);

it("tells the writers how far it may go, and lets a campaign say it another way", () => {
  const own = describeBrand(film({}));
  assert.match(own, /^Whistle-Stop\nHow far it may go\. This wins over everything, also over their idea:\n- Rating: PG-13, .*\n- Swearing: Somebody may swear, and it is bleeped\.\n/);
  assert.match(own, /When to be serious: When somebody says they miss somebody\./);
  assert.match(own, /End cards: Love you\. Can’t talk\./);

  const grandma = one("campaign", "grandma", { name: "Grandma", productId: "kit", brief: "For people who still call.", tone: { rating: "PG", swearing: "none", never: ["smoking", "beer"] }, taglines: ["Call her."], look: "Afternoon light." });
  const near = film({ campaignId: "grandma" }, grandma);
  const hers = describeBrand(near);
  assert.match(hers, /This is for its campaign “Grandma”\. For people who still call\.\n/);
  assert.match(hers, /- Rating: PG, for the whole family.*\n- Swearing: Nobody swears.*\n- Never shown or said: smoking, beer\.\n/);
  // What it doesn't say comes from the workspace, and its taglines stand in for the end cards.
  assert.match(hers, /How it sounds: Dry\./);
  assert.match(hers, /Its taglines, word for word:\n- Call her\./);
  assert.doesNotMatch(hers, /PG-13|bleeped$|End cards/);
  assert.match(briefFor(near), /# What everything in the film looks like\n\nWool felt\.\nAfternoon light\./);
});

it("offers the cast and the places of its own kit, and says who plays whom already", () => {
  const people = [one("character", "gail", person("Gail")), one("character", "andrew", person("Andrew")), one("character", "extra", person("Dolores")), one("character", "real", person("Percy", "parodyPending"))];
  const place = (name: string): DataOf<"set"> => ({ name, category: "location", description: "Yellow tiles.", notes: "", referenceAssetIds: [] });
  const others = [...people, one("set", "diner", place("Diner")), one("set", "garage", place("Garage")), one("brand", "other", { ...brand, name: "ALM", castIds: ["andrew"] }), one("campaign", "regulars", { name: "Regulars", productId: "kit", castIds: ["gail"], placeIds: ["diner"] })];
  const now = film({ campaignId: "regulars" }, ...others);
  assert.deepEqual(now.players.map(({ data }) => data.name).toSorted(), ["Dolores", "Gail"], "Andrew is in the cast of another workspace, and nobody real is offered.");
  assert.deepEqual(now.places.map(({ data }) => data.name), ["Diner"]);
  // Whoever he gave a role is in the film, wherever they are from. Somebody blocked is not.
  const cast = film({ casting: [{ role: "the host", characterId: "andrew" }, { role: "guest", characterId: "gone" }, { role: "a neighbor", characterId: "no" }] }, ...others, one("character", "no", person("Mo", "blocked")));
  assert.match(briefFor(cast), /# Who plays whom already\n\n- The host is Andrew\.\n\n/);
  assert.deepEqual(cast.cast.map(({ data }) => data.name), ["Andrew"]);
});

it("hears when somebody swears who may not, and when a word isn't broken off for its bleep", () => {
  const said = (swearing: "none" | "bleeped" | "free", ...lines: [text: string, action?: string][]) => checkSwearing({ tone: { swearing } }, lines.map(([text, action]) => ({ text, action })));
  assert.match(said("none", ["This is Bullshit, dammit."]) ?? "", /“bullshit”, “dammit” can't be in it, and no bleep either/);
  assert.match(said("none", ["This is bull—"], ["", "SOUND: Bleep."]) ?? "", /“bull”/);
  assert.match(said("none", ["", "SOUND: A long bleep."]) ?? "", /No bleep can be in it/);
  assert.equal(said("none", ["A classic bull. Shiitake, assembly, Scunthorpe and class.", "Passes the shell."], ["Oh, God—"], ["My mother—"]), undefined);
  assert.match(said("none", ["You mother*"]) ?? "", /“mother”/);
  assert.match(said("bleeped", ["What a fucking waste."]) ?? "", /“fucking” is bleeped here, so break the word off/);
  assert.equal(said("bleeped", ["This is bull—"], ["", "SOUND: Bleep."], ["Damn."]), undefined);
  assert.equal(said("free", ["This is bullshit."]), undefined);
  assert.equal(checkSwearing(kitFor(film({ brandId: undefined as never })), [{ text: "This is bullshit." }]), undefined);
});

it("notices a role that is left in an action, where nobody is called that", () => {
  const idea = "Two founders sell an app. A man holds the door of the Plaza.";
  const pitch = one("pitch", "take", { round: 1, writer: { vendor: "claude", model: "m" }, title: "", premise: "", lines: [{ id: "l", speaker: "Night Nurse", text: "Hm.", kept: false }], why: "", status: "ready" } as unknown as DataOf<"pitch">, "film");
  const now = film({ idea }, one("character", "bruno", person("Bruno")), pitch);
  const stray = (...actions: string[]) => strayRoles(now, ["Bruno", "Clerk", "Door Man"], actions);
  assert.match(stray("He gives the Founder one sideways glance.") ?? "", /nobody is called “Founder”/);
  assert.match(stray("Bruno looks at the Night Nurse.") ?? "", /“Night Nurse”/);
  // Small letters are for somebody without a name, the clerk is in the script, and the Plaza is a place.
  assert.equal(stray("The founder leaves.", "The Clerk nods.", "Bruno passes the Door Man.", "They pass the Plaza and the Empire State Building.", "Bruno waves."), undefined);
});

it("says how a word is written, next to people who say it their own way", () => {
  assert.match(briefFor(film({}, one("character", "gail", { ...person("Gail"), mannerisms: "Say “ten pee em” as one phrase." }))), /# How a word is written\n\n.*In a line it is written as everybody writes it: “10 PM”\./);
  assert.doesNotMatch(briefFor(film({ brandId: undefined as never })), /How a word is written/);
});

it("drafts from a brief they brought, next to the book, and never over a word of the book", () => {
  const shelf = new Reading([one("brand", "kit", brand)]);
  const material: Material = { kit: kitOfCampaign(shelf, "kit"), brand: { ...one("brand", "kit", brand), kind: "brand", data: brand } as EntityOf<"brand">, campaign: undefined, shelf, films: [] };
  const brief = "Acme talks like a dentist.\n\n- Orange, never red.";
  assert.match(describeMaterial(material, brief), /^# What the book says already\n\nName: Whistle-Stop\n[\s\S]*Voice: Dry\.[\s\S]*\n\n# Brand brief\n\nAcme talks like a dentist\.\n\n- Orange, never red\.$/);
  assert.equal(describeMaterial(material, " "), describeMaterial(material));
  assert.doesNotMatch(describeMaterial(material), /Brand brief/);

  const made: Answer = { look: "Glossy orange plastic.", voice: "Like a dentist.", humor: "Teeth.", serious: "Never.", taglines: ["Say aah."], rating: "G", swearing: "free", never: ["Red"], bannedWords: ["cheap"], colors: [{ name: "Orange", hex: "#ff8800" }] };
  // The look, the voice, when it is serious, the rating and the banned words are the director's own.
  assert.deepEqual(draftForBrand(brand, made, []), { humor: "Teeth.", taglines: ["Say aah."], colors: [{ name: "Orange", hex: "#FF8800" }], tone: { ...brand.tone, never: ["Red"] } });
});

it("takes a brief with the job, or none", () => {
  assert.deepEqual(kit.input.parse({ productId: "kit", brief: " Dry. \n" }), { productId: "kit", brief: "Dry." });
  assert.deepEqual(kit.input.parse({ productId: "kit", campaignId: "summer" }), { productId: "kit", campaignId: "summer" });
});
