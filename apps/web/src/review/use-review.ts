import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Film, noteFrame } from "../film";
import type { ProjectFilm } from "../player";
import { usePlayerState } from "../player";
import { here, moveTo, useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { markSeen } from "./actions";
import { hasReply } from "./Answer";
import { crewOf, type Groups, groupNotes, type Note } from "./note-stage";
import { currentOrders, watchOrders } from "./orders";

/** He has looked at a finished note once it has been open this long. */
const LOOK_MS = 900;
const LAST = Number.MAX_SAFE_INTEGER;

export type Review = {
  film: Film | undefined;
  groups: Groups;
  selected: Note | undefined;
  /** Goes to a note: its cut, its frame and its row. */
  open: (note: Note) => void;
  close: () => void;
};

/** The notes on a project by stage, and the one that is open. */
export function useReview(projectFilm: ProjectFilm): Review {
  const { projectId, player } = projectFilm;
  const store = useStore();
  const { film } = usePlayerState(player);
  const notes = useSelect((each) => each.list("note", projectId));
  const jobs = useSelect((each) => each.list("job", projectId));
  const orders = useSyncExternalStore(watchOrders, currentOrders);
  const crew = useMemo(() => crewOf(jobs, orders), [jobs, orders]);
  const noteId = useSpot((at) => at.note);
  const selected = notes.find(({ id }) => id === noteId);
  /** A finished note stays in its place for as long as it is open, even once the studio knows he saw it. */
  const [kept, setKept] = useState<string>();
  if (kept !== noteId && selected?.data.state === "done") setKept(noteId);
  const groups = useMemo(() => {
    const stays = (note: Note): Note => (note.id === kept && note.id === noteId && note.data.state === "seen" ? { ...note, data: { ...note.data, state: "done" } } : note);
    const isHere = (note: Note) => film && (note.data.target.cutId ?? projectId) === film.id;
    return groupNotes(notes.map(stays), crew, (note) => (film && isHere(note) ? noteFrame(film, note.data.target, projectId) : LAST));
  }, [notes, crew, film, projectId, kept, noteId]);

  /** The one he opened here, so that its own address does not open it again. */
  const opened = useRef<string>(undefined);

  const open = useCallback(
    (note: Note) => {
      opened.current = note.id;
      const { cutId } = note.data.target;
      projectFilm.show(cutId);
      const shown = player.getState().film;
      const frame = shown && noteFrame(shown, note.data.target, projectId);
      player.pause();
      if (frame !== undefined) player.seek(frame);
      moveTo({ note: note.id, cut: cutId, ...(frame !== undefined && { f: frame }) });
    },
    [projectFilm, player, projectId],
  );
  const close = useCallback(() => {
    opened.current = undefined;
    moveTo({ note: undefined });
  }, []);

  const isReady = film !== undefined && film.frames > 0;
  useEffect(() => {
    if (!isReady || !selected || opened.current === selected.id) return;
    // A link, such as one on Home or in Cmd+K, names only the note. One with a frame is where he left off.
    const place = here();
    if (place.kind === "project" && place.at.f !== undefined) opened.current = selected.id;
    else open(selected);
  }, [isReady, selected, open]);

  useLooked(store, selected);
  return { film, groups, selected, open, close };
}

/**
 * Marks a finished note as seen when he turns away from it, so it stays where it is while he looks. One
 * he has begun to answer is not over, so it stays on the page with his words.
 */
function useLooked(store: ReturnType<typeof useStore>, note: Note | undefined): void {
  const id = note?.data.state === "done" ? note.id : undefined;
  useEffect(() => {
    if (!id) return undefined;
    let looked = false;
    const timer = setTimeout(() => {
      looked = true;
    }, LOOK_MS);
    const mark = () => {
      const now = store.get("note", id);
      if (looked && now?.data.state === "done" && !hasReply(id)) void markSeen(store, now);
      looked = false;
    };
    // Putting the app away is turning away too.
    const away = () => document.visibilityState === "hidden" && mark();
    document.addEventListener("visibilitychange", away);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", away);
      mark();
    };
  }, [store, id]);
}

/** Plays the film as it was before a note, or as it is after it, around the moment the note is about. */
export function useProofPlayer(projectFilm: ProjectFilm, note: Note) {
  const [side, setSide] = useState<"before" | "after">("after");
  const { player, projectId } = projectFilm;
  useEffect(
    () => () => {
      projectFilm.playInstead();
      player.clearRange();
    },
    [projectFilm, player, note.id],
  );
  const play = (which: "before" | "after", version: Film | undefined) => {
    setSide(which);
    player.pause();
    player.clearRange();
    projectFilm.playInstead(version);
    const { film } = player.getState();
    if (!film) return;
    const { target } = note.data;
    const frame = noteFrame(film, target.cutId && film.id !== target.cutId ? { ...target, cutId: film.id } : target, projectId) ?? 0;
    const line = film.beats.find(({ id }) => id === target.beatId)?.frames ?? 0;
    const at = Math.max(0, frame - 2 * film.fps);
    const end = Math.min(film.frames, frame + Math.max(line, 3 * film.fps) + film.fps);
    player.loop({ at, frames: end - at });
    player.seek(at);
    player.play();
  };
  return { side, play };
}
