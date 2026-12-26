import { bringToKit } from "../brands/bring-to-kit";
import { openForEdit } from "../brands/versions";
import type { Campaign } from "../campaigns/campaigns";
import { startKitJob } from "../kit/use-kit-job";
import { isPicture } from "../products/IconCard";
import { makeProduct, type Product, productAt } from "../products/products";
import { LONGEST_BRIEF } from "../protocol";
import { isPrivate } from "../splicey/private";
import type { Store } from "../store";
import { extractDocumentText, isSupportedDocument } from "../story/extract-document";

/** For the `accept` of a file input. */
export const BRIEF_ACCEPT = ".pdf,.docx,.md,.txt,image/*";

type For = { product: Product | undefined; campaign: Campaign | undefined; /** What a new Brand Kit is called when the file has no name of its own. */ title: string };

/**
 * A brief the director brought along with an idea: documents to draft the Brand Kit from, and pictures of its look.
 * Documents are read in this window. Their words go to whoever drafts for the kit, which for a private one is only a
 * model on this computer. Returns the kit it is for by now, or nothing when there was nothing to use.
 */
export async function bringBrief(store: Store, files: readonly File[], { product, campaign, title }: For): Promise<string | undefined> {
  const pictures = files.filter(isPicture);
  const documents = files.filter((file): boolean => !isPicture(file));
  const { words, problem } = await wordsIn(documents);
  if (problem) store.say(problem);
  if (words === "" && pictures.length === 0) return undefined;
  // A camera's name for a picture says nothing about a brand.
  const id = product?.id ?? makeProduct(store, nameFrom(documents[0]?.name ?? "") || title || "New brand");
  const arrived = addPictures(store, id, campaign, pictures);
  if (words !== "") void draftFrom(store, id, campaign, words, arrived);
  return id;
}

async function wordsIn(files: readonly File[]): Promise<{ words: string; problem?: string }> {
  const found: string[] = [];
  let problem: string | undefined;
  for (const file of files) {
    try {
      if (!isSupportedDocument(file)) throw new Error(`ALM can’t read ${file.name}. A brief is a .pdf, .docx, .md or .txt file, or pictures.`);
      found.push((await extractDocumentText(file)).text.trim());
    } catch (error) {
      problem ??= error instanceof Error ? error.message : `ALM can’t read ${file.name}.`;
    }
  }
  return { words: found.join("\n\n"), ...(problem && { problem }) };
}

/** Its words, and nothing they wrote in the kit: ALM only ever drafts what is empty there. */
async function draftFrom(store: Store, id: string, campaign: Campaign | undefined, words: string, arrived: Promise<void>): Promise<void> {
  await arrived;
  const brief = shortened(words);
  if (!(await startKitJob(store, "kit", id, campaign?.id, brief))) return;
  const name = campaign?.data.name ?? productAt(store, id)?.name ?? "your brand";
  const cut = brief.length < words.length ? " It is a long one, so ALM reads the beginning." : "";
  store.say(campaign ? `ALM is filling in what ${name} doesn’t say yet, from your brief.${cut}` : `ALM is drafting ${name} from your brief. The draft waits in its Brand Kit until you take it.${cut}`);
}

/** To the end of a paragraph, or else of a word. The studio counts whole letters, so one that takes two places here counts once. */
function shortened(words: string): string {
  const letters = [...words];
  if (letters.length <= LONGEST_BRIEF) return words;
  const start = letters.slice(0, LONGEST_BRIEF).join("");
  const end = [start.lastIndexOf("\n"), start.search(/\s\S*$/)].find((at) => at > start.length / 2) ?? start.length;
  return start.slice(0, end).trimEnd();
}

const LONGEST_WAIT_MS = 10_000;

/** Resolves once they are in the kit, or in the campaign the brief is for, so whoever drafts sees them too. With a slow line it goes on without them. */
function addPictures(store: Store, id: string, campaign: Campaign | undefined, pictures: readonly File[]): Promise<void> {
  if (pictures.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, LONGEST_WAIT_MS);
    let left = pictures.length;
    const arrived = () => {
      left -= 1;
      if (left === 0) resolve();
    };
    void store.uploads.add(pictures, {
      projectId: null,
      silentOnly: false,
      goal: { to: "library" },
      // As the kit is by now. Its first version, which gave it this id, may be gone or have said something else.
      workspace: isPrivate(store, productAt(store, id)?.kit.id ?? id) ? "private" : "studio",
      onStored: (stored) => void bringToKit(store, stored, (own) => addToLook(store, id, campaign?.id, own)).finally(arrived),
    });
  });
}

function addToLook(store: Store, id: string, campaignId: string | undefined, assetId: string): void {
  const whose = campaignId ? "campaign" : "brand";
  const asset = store.get("asset", assetId)?.data;
  // The studio may have had this very file before, and know more about it. The look goes along with every drawing.
  if (asset?.photoOfPerson || asset?.rights === "blocked") {
    store.say(asset.photoOfPerson ? `${asset.name} is a photo of somebody, so it isn’t in the look of the ${whose}.` : `${asset.name} is blocked, so it isn’t in the look of the ${whose}.`);
    return;
  }
  if (campaignId) {
    const look = store.get("campaign", campaignId)?.data.lookAssetIds ?? [];
    if (store.get("campaign", campaignId) && !look.includes(assetId)) store.change("Add a picture of the look", (tx) => tx.patch("campaign", campaignId, { lookAssetIds: [...look, assetId] }));
    return;
  }
  // As the kit is by now. The one before can have started its next version.
  const kit = productAt(store, id)?.kit;
  const before = kit?.data.lookAssetIds ?? [];
  if (kit && !before.includes(assetId)) openForEdit(store, kit.id, { lookAssetIds: [...before, assetId] }, "Add a picture of the look");
}

/** What a file is called says which brand it is about, and around that mostly what it is. */
const FILE_WORDS = "brand|branding|style|creative|visual|identity|brief|briefing|guide|guides|guideline|guidelines|book|kit|sheet|manual|deck|final|draft|copy|new|v\\d+(?:\\.\\d+)*|20\\d\\d|\\(\\d+\\)";
const AROUND = new RegExp(`^(?:(?:${FILE_WORDS})(?=[\\s-]|$)|[\\s–—-])+|(?:(?:(?<=[\\s-])|^)(?:${FILE_WORDS})|[\\s–—-])+$`, "gi");
const LONGEST_NAME = 48;

/** "Whistle-Stop_Brand-Guidelines_v2 (1).pdf" is for Whistle-Stop. */
export function nameFrom(fileName: string): string {
  const bare = fileName.replace(/\.\w+$/, "").replace(/[_\s]+/g, " ");
  return bare.replace(AROUND, "").slice(0, LONGEST_NAME).trim();
}
