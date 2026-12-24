import { applySpecStreamPatch, createMixedStreamParser } from "@json-render/core";

/** A part of a reply, in the order he said it. A card's spec is as the model wrote it, so ask `safeSpec` before showing it. */
export type Part = { is: "words"; text: string } | { is: "card"; spec: Record<string, unknown> };

/** A line that is meant for a card, whether or not it is whole. */
const PATCH_LINE = /^\s*\{\s*(?:"|$)/;
/** How a code block of cards may start. */
const OPENINGS = ["```spec", "```json", "```jsonl"];
/** Whether there is any of that. Most replies are words alone, and those stay exactly as they are. */
const HAS_CARDS = /^[^\S\n]*(?:\{[^\S\n]*(?:"|$)|```(?:spec|jsonl?)[^\S\n]*$)/m;
/** Models like to put them in a code block. Nobody needs to see that, and one that is never closed must not take the words after it along. */
const FENCES = /^[^\S\n]*```(?:spec|jsonl?)?[^\S\n]*(?:\n|$)/gm;

/** The last line may still become a patch, and nobody should see one being written. */
function withoutHalfLine(reply: string): string {
  const start = reply.lastIndexOf("\n") + 1;
  const last = reply.slice(start).trim();
  return last && (PATCH_LINE.test(last) || OPENINGS.some((opening) => opening.startsWith(last))) ? reply.slice(0, start) : reply;
}

/**
 * Takes a reply apart into what he says and the cards he shows. A line that was meant for a card and is broken is in
 * neither. `isOver` is false while he is still talking.
 */
export function splitReply(reply: string, isOver = true): Part[] {
  const text = isOver ? reply : withoutHalfLine(reply);
  if (!HAS_CARDS.test(text)) return [{ is: "words", text: text === reply ? reply : text.trimEnd() }];
  const parts: Part[] = [];
  const parser = createMixedStreamParser({
    onText: (line) => {
      if (PATCH_LINE.test(line)) return;
      const last = parts.at(-1);
      if (last?.is === "words") last.text += line;
      else parts.push({ is: "words", text: line });
    },
    onPatch: (patch) => {
      if (!["add", "replace", "remove"].includes(patch.op) || typeof patch.path !== "string") return;
      let card = parts.findLast((part) => part.is === "card");
      if (!card || (patch.op === "add" && patch.path === "/root" && "root" in card.spec)) parts.push((card = { is: "card", spec: {} }));
      try {
        applySpecStreamPatch(card.spec, patch);
      } catch {
        // The card is as it was without it.
      }
    },
  });
  parser.push(text.replace(FENCES, ""));
  parser.flush();
  return parts.flatMap((part): Part[] => {
    if (part.is === "card") return [part];
    const trimmed = part.text.trim();
    return trimmed ? [{ is: "words", text: trimmed }] : [];
  });
}

/** Only what he said. Whatever asks what the director was told, such as the rule about prices, goes by this. */
export const wordsOf = (reply: string): string => splitReply(reply).flatMap((part) => (part.is === "words" ? [part.text] : [])).join("\n");
