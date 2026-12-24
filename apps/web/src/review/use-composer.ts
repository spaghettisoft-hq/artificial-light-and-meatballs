import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import * as z from "zod/mini";
import { type Film, type Scope, targetAt } from "../film";
import type { Box } from "../protocol";
import { box } from "../protocol/kinds";
import type { FilmPlayer } from "../player";
import { useStore } from "../store";
import { leaveNote } from "./actions";

/** What he is writing and what it is about. It outlives the window, so it is checked when it comes back. */
const draftNote = z.object({
  text: z.string(),
  /** The cut or the live film he was watching. */
  film: z.string(),
  frame: z.number(),
  scope: z.enum(["frame", "line", "scene"]),
  region: z.optional(box),
  /** The part he marked with I and O. */
  range: z.optional(z.object({ at: z.number(), frames: z.number() })),
  /** About all of it, such as the sound. */
  whole: z.optional(z.boolean()),
});
type Draft = z.infer<typeof draftNote>;

export type Composer = ReturnType<typeof useComposer>;

const keyOf = (projectId: string) => `alm.note.${projectId}`;

function savedDraft(projectId: string): Draft | null {
  try {
    const saved = draftNote.safeParse(JSON.parse(localStorage.getItem(keyOf(projectId)) ?? "null"));
    return saved.success ? saved.data : null;
  } catch {
    return null;
  }
}

function keepDraft(projectId: string, draft: Draft | null): void {
  try {
    if (draft?.text.trim()) localStorage.setItem(keyOf(projectId), JSON.stringify(draft));
    else localStorage.removeItem(keyOf(projectId));
  } catch {
    // It is still in the field until the window closes.
  }
}

/**
 * The note being written. Every keystroke is on this device at once, so a crash halfway through a
 * sentence loses nothing. It becomes a note on Return, or when he turns to something else.
 */
export function useComposer(projectId: string, player: FilmPlayer) {
  const store = useStore();
  const [draft, setDraft] = useState(() => savedDraft(projectId));
  const latest = useRef(draft);
  /** One in the room, and one on the picture for when it fills the screen. */
  const fields = useRef(new Set<HTMLTextAreaElement>());

  const change = useCallback(
    (next: Draft | null) => {
      latest.current = next;
      keepDraft(projectId, next);
      setDraft(next);
    },
    [projectId],
  );

  const actions = useMemo(() => {
    const pin = (): Draft => {
      const { film, range, looping } = player.getState();
      const { frame } = player;
      // The part he marked with I and O is what he means, but not a loop that something else set.
      const marked = range && !looping && frame >= range.at && frame <= range.at + range.frames ? range : undefined;
      return { text: "", frame, scope: "frame", film: film?.id ?? projectId, ...(marked && { range: marked }) };
    };
    const focus = () => {
      const all = [...fields.current];
      // While the picture has the whole screen, the room is still there behind it.
      const field = all.find((each) => each.closest("[data-full]")) ?? all.find((each) => each.checkVisibility());
      if (!field || document.activeElement === field) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    };
    /** Stops the film, pins the frame and gives him the caret, all before the next paint. */
    const open = (about: { region?: Box; whole?: boolean } = {}) => {
      player.pause();
      const now = latest.current;
      const next = now?.text ? now : pin();
      // On a phone the page makes room for the keyboard, and it has to be there before the caret is.
      flushSync(() => change({ ...next, ...about }));
      focus();
    };
    const write = (text: string) => change({ ...(latest.current ?? pin()), text });
    const aim = (scope: Scope) => {
      const now = latest.current ?? pin();
      const { range: _range, region, ...rest } = now;
      change({ ...rest, scope, ...(scope === "frame" && region && { region }) });
      focus();
    };
    /** Keeps the words as a note of his. Empty words are nothing. Returns the frame it was on. */
    const save = (): { id: string | null; frame: number } => {
      const now = latest.current;
      const film: Film | undefined = player.getState().film;
      change(null);
      if (!now) return { id: null, frame: player.frame };
      const body = now.text.trim();
      if (!body || !film) return { id: null, frame: now.frame };
      const isScene = (id: string) => store.get("scene", id) !== undefined;
      const target = now.whole
        ? now.film === projectId ? {} : { cutId: now.film }
        : film.id === now.film ? targetAt(film, now, { liveId: projectId, isScene }) : elsewhere(now, projectId);
      return { id: leaveNote(store, projectId, { body, target, source: "owner" }), frame: now.frame };
    };
    const blur = () => {
      for (const field of fields.current) if (document.activeElement === field) field.blur();
    };
    return {
      open,
      write,
      aim,
      focus,
      save,
      /** Return: keeps it, and the film goes on from two seconds before. */
      finish: () => {
        const { frame } = save();
        blur();
        player.playFrom(frame);
      },
      /** Escape, or a turn to something else: keeps what there is and stays put. Returns the note. */
      leave: () => {
        const { id } = save();
        blur();
        return id;
      },
      attach: (field: HTMLTextAreaElement | null) => {
        if (!field) return undefined;
        fields.current.add(field);
        return () => void fields.current.delete(field);
      },
    };
  }, [player, projectId, store, change]);

  // Words that a crash left behind wait in the field with their frame, exactly as they were.
  useEffect(() => {
    const now = latest.current;
    if (now) player.seek(now.frame);
  }, [player]);

  return useMemo(() => ({ ...actions, draft }), [actions, draft]);
}

/** He moved to another cut before he finished. The note stays with the film it was written on. */
const elsewhere = ({ film, frame }: Draft, projectId: string) => (film === projectId ? { start: frame } : { cutId: film, start: frame });
