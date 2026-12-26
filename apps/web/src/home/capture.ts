import type { Campaign } from "../campaigns/campaigns";
import type { Product } from "../products/products";
import type { DataOf } from "../protocol";
import { forgetScroll } from "../shell/scroll";
import { go, projectHref } from "../shell/router";
import { losesSound, type Store } from "../store";
import { startFromScript, startRun } from "../writers/start";

export type Draft = {
  text: string;
  type: DataOf<"project">["type"];
  links: string[];
  files: AttachedFile[];
  /** It starts at once, and goes on until the rough cut is drawn. */
  hasWriters: boolean;
  /** It is the script already, and goes straight to scenes. */
  isScript?: boolean;
  /** What it's for. */
  product: Product | undefined;
  campaign?: Campaign | undefined;
};

/** `silent` is only there when the director chose. */
export type AttachedFile = { file: File; silent?: boolean };

export const isSilent = ({ file, silent }: AttachedFile, type: Draft["type"]): boolean => silent ?? losesSound(file, { type });

/** A picture or a clip with nothing else is something to laugh at. */
export const isMemeStuff = (files: readonly File[]): boolean => files.length > 0 && files.every(({ type }) => /^(image|video)\//.test(type));
/** What the writers can work on. */
export const canPitch = (type: Draft["type"]): boolean => type === "commercial" || type === "presentation";

const LONGEST_TITLE = 48;

/** Where a sentence can stop and still make sense: at a comma, or before a clause. */
const CLAUSE = /[,;:–—]|\s(?:so \w+ that|that|who|whose|which|while|because|when|where|until|unless|although|but|and|if|after|before|since|then)\s/gi;
/** Shorter than this is too little to go by. */
const SHORTEST_TITLE = 12;

/** A working title: the first sentence, or as much of it as makes sense by itself. */
export function titleFrom(text: string): string {
  const first = text.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";
  const bare = first.replace(/[.]+$/, "");
  if (bare.length <= LONGEST_TITLE) return bare;
  const stops = [...bare.matchAll(CLAUSE)].map(({ index }) => index);
  const stop = stops.findLast((at) => at >= SHORTEST_TITLE && at <= LONGEST_TITLE);
  if (stop !== undefined) return bare.slice(0, stop).trimEnd();
  const cut = bare.slice(0, LONGEST_TITLE);
  // Nowhere to stop, so it says that there is more.
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), LONGEST_TITLE / 2)).replace(/[\s-]+$/, "")}…`;
}

export function linkIn(text: string): string | null {
  const trimmed = text.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  return URL.canParse(trimmed) ? trimmed : null;
}

const siteOf = (link: string) => new URL(link).hostname.replace(/^www\./, "");

/** Turns an idea into a project. Returns its ID, or null when there is nothing to capture. */
export function captureIdea(store: Store, { text, type, links, files, hasWriters, isScript, product, campaign }: Draft): string | null {
  const idea = text.trim();
  const title = titleFrom(idea) || (links[0] && siteOf(links[0])) || files[0]?.file.name.replace(/\.\w+$/, "") || "";
  if (!title) return null;
  let id = "";
  store.change("Capture an idea", (tx) => {
    id = tx.create("project", {
      projectId: null,
      data: {
        type,
        title,
        ...(idea && { idea }),
        stage: "idea",
        workspace: "studio",
        ...(product && { brandId: product.kit.id }),
        ...(campaign && { campaignId: campaign.id }),
        fps: 24,
        aspect: type === "meme" || type === "image" ? "1:1" : "16:9",
        archived: false,
      },
    });
    for (const url of links) tx.create("reference", { projectId: id, data: { url, title: siteOf(url), borrow: "" } });
  });
  for (const each of files) void store.uploads.attach(id, each.file, isSilent(each, type));
  if (canPitch(type)) {
    if (isScript) startFromScript(store, id);
    else if (hasWriters) startRun(store, id);
  }
  return id;
}

/** Whether somebody writes at once, and he can watch them in Script. */
export const isWatched = ({ type, hasWriters, isScript }: Pick<Draft, "type" | "hasWriters" | "isScript">): boolean => (hasWriters || isScript === true) && canPitch(type);

/** Where he goes next: to Script, where it is written, or to the top of Home. */
export function followIdea(projectId: string, draft: Draft): void {
  const { type } = draft;
  if (isWatched(draft)) {
    go(projectHref(projectId, {}, "script"));
    return;
  }
  // A picture is made on one screen in a minute, and three memes are on their way already.
  if (type === "image" || type === "meme") {
    go(projectHref(projectId));
    return;
  }
  forgetScroll("home");
  go("/");
}
