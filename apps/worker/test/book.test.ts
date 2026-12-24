// ALM fills in a workspace's book, with the real API, the real worker and pretend agents.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { proofTag } from "../../web/src/kit/proof-tag.ts";
import { newId } from "../../web/src/protocol/index.ts";
import { fakeAgents } from "./fake-agents.ts";
import { openStudio } from "./studio.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-book-"));
after(() => rm(folder, { recursive: true, force: true }));
// The worker looks for its tools when it starts.
const agents = await fakeAgents(folder);
const { create, asOwner, library, at, upload, derived } = await openStudio();

const nothing = { look: "", voice: "", humor: "", serious: "", taglines: [], rating: "", swearing: "", never: [], bannedWords: [], colors: [] };
const book = { name: "Radio", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "Dry.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
const radio = await create("brand", book, newId(), null);
await create("project", { type: "commercial", title: "The window", idea: "Gail never blinks.", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false, brandId: radio.id });

it("offers a workspace what it doesn't say yet, from what he made for it, and changes nothing itself", async () => {
  await agents.play([{ tool: "claude", say: { ...nothing, voice: "Warm.", humor: "Nobody blinks.", rating: "PG" } }]);
  const { status, result, error } = await asOwner("kit", { productId: radio.id });
  assert.equal(status, "succeeded", error);
  assert.deepEqual(result, { draft: { humor: "Nobody blinks.", tone: { rating: "PG" } } });
  const [asked] = await agents.requests();
  assert.match(asked?.prompt ?? "", /Voice: Dry\.[\s\S]*The window[\s\S]*Gail never blinks\./);
  assert.equal((await library.find("brand", radio.id, null))?.data.humor, undefined);
});

it("fills in a campaign from his one sentence, and leaves what he wrote in it", async () => {
  const campaign = await create("campaign", { name: "Grandma", productId: radio.id, brief: "PG, nobody smokes", humor: "She is the funny one." }, newId(), null);
  await agents.play([{ tool: "claude", say: { ...nothing, humor: "Somebody else is.", rating: "PG", swearing: "none", never: ["Smoking"] } }]);
  const { status, error } = await asOwner("kit", { productId: radio.id, campaignId: campaign.id });
  assert.equal(status, "succeeded", error);
  const now = await library.find("campaign", campaign.id, null);
  assert.equal(now?.data.humor, "She is the funny one.");
  assert.deepEqual(now?.data.tone, { rating: "PG", swearing: "none", never: ["Smoking"] });
  assert.match((await agents.requests())[0]?.prompt ?? "", /Their sentence: PG, nobody smokes/);
});

it("draws a person, a place and a card in the look, and the page finds them later", async () => {
  await ffmpeg(["-f", "lavfi", "-i", "color=c=orange:s=320x180:d=1", "-frames:v", "1", at("look.png")]);
  const look = await upload(at("look.png"), { mime: "image/png", projectId: null, origin: "upload" });
  await derived(look);
  const now = await library.find("brand", radio.id, null);
  assert(now);
  // The film uses this version, and a look is the director's to give.
  await create("brand", { ...now.data, version: 2, previousId: radio.id, productId: radio.id, look: "Wool felt.", lookAssetIds: [look], taglines: ["Tune in."] }, newId(), null);
  // ALM keeps equal files once, so each drawing is another color.
  const left = { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 1, resetsAt: 0 }, secondary: null } };
  const inColor = async (color: string, when?: string) => {
    await ffmpeg(["-f", "lavfi", "-i", `color=c=${color}:s=320x180:d=1`, "-frames:v", "1", at(`${color}.png`)]);
    return { tool: "codex" as const, left, say: "Done.", draw: (await readFile(at(`${color}.png`))).toString("base64"), ...(when && { when }) };
  };
  await agents.play([await inColor("red", "“Tune in.”"), await inColor("green", "A small kitchen"), await inColor("blue")]);
  const { status, result, error } = await asOwner("proof", { productId: radio.id });
  assert.equal(status, "succeeded", error);
  const made = await Promise.all((result?.assetIds as string[]).map((id) => library.find("asset", id, null)));
  assert.deepEqual(made.map((one) => [one?.data.name, one?.projectId, one?.data.tags.includes(proofTag(radio.id))]), ["person", "place", "card"].map((kind) => [`Radio, a ${kind}.png`, null, true]));
  const asked = await agents.requests();
  assert.deepEqual(asked.map(({ pictures }) => pictures), [1, 1, 1]);
  assert(asked.every(({ prompt }) => prompt.includes("Wool felt.")));
  const card = asked.find(({ prompt }) => prompt.includes("“Tune in.”"));
  assert(card && !card.prompt.includes("No text"));

  // One that doesn't come is said, and the others are kept.
  await agents.play([await inColor("yellow", "“Tune in.”"), { tool: "codex", left, when: "A small kitchen", say: "I would rather not." }, await inColor("purple")]);
  const again = await asOwner("proof", { productId: radio.id });
  assert.equal(again.status, "failed");
  assert.match(again.error ?? "", /^Only 2 of the three came out this time/);
});
