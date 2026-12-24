import type { Store } from "../../store";
import { saveEdit } from "../actions";
import type { Cut, Edit } from "../edit/shots";
import { type News, shaped } from "./child";
import { isReshaped } from "./names";
import { bringBack, filling, remembering, renew, renewMusic, reorder, without } from "./scenes";

/**
 * The child with the parent's news in it. What he did here to other scenes stays, and so does how shots are
 * framed. In another shape, what comes in fills the frame too.
 */
export function withNews(edit: Edit, { before, newest: { data }, changed, added, removed, music, isReordered, hasNewMix }: News, isReshaped: boolean): Edit {
  const parent = isReshaped ? { ...data, ...filling(data) } : data;
  let next = remembering(edit, before);
  for (const id of removed) next = without(next, id);
  if (isReordered) next = reorder(next, parent);
  for (const id of changed) next = renew(next, parent, id);
  for (const id of added) next = bringBack(next, parent, id);
  // The film may have changed the music of a scene that it left out.
  for (const id of [...removed, ...music]) next = renewMusic(next, parent, id);
  if (!hasNewMix) return next;
  const { scores, activeScoreId, duckDb, targetLufs } = parent.mix;
  const { activeScoreId: _old, ...mix } = next.mix;
  const tracks = next.mix.tracks.flatMap((track) => {
    const level = parent.mix.tracks.find(({ id }) => id === track.id);
    if (level) return { ...track, gainDb: level.gainDb, muted: level.muted };
    // A track with nothing on it is only a fader, and the film took this one back.
    return track.clips.length > 0 ? track : [];
  });
  const missing = parent.mix.tracks.filter(({ id, clips }) => clips.length === 0 && !tracks.some((track) => track.id === id));
  return { ...next, mix: { ...mix, scores, duckDb, targetLufs, tracks: [...tracks, ...missing], ...(activeScoreId && { activeScoreId }) } };
}

/**
 * Marks what is new as seen, with or without taking it. One step, so one undo gives the offer back. An
 * approved version stays as it is, and what is new goes into the next.
 */
export function settleNews(store: Store, child: Cut, news: News, take: boolean): string {
  const { newest } = news;
  const basis = { ...child.data.basis, [newest.id]: store.revisionOf(newest) };
  if (take) {
    const isOther = isReshaped(child, newest);
    const sections = isOther ? shaped(store, child.projectId, newest.data.sections, child.data.format) : newest.data.sections;
    const next = withNews(child.data, { ...news, newest: { ...newest, data: { ...newest.data, sections } } }, isOther);
    return saveEdit(store, child, `Take the changes from ${newest.data.name}`, next, { basis }).cutId;
  }
  store.change(`Leave ${child.data.name} as it is`, (tx) => tx.patch("cut", child.id, { basis }));
  return child.id;
}
