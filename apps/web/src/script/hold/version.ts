import type { EntityOf } from "../../protocol";
import type { Reader } from "../../store";
import { beatsOf } from "../../story/read";
import { type Hold, type Line, wordsIn } from "./model";
import { plain, type Row, rowsOf, wrap } from "./rows";

/** Where a row of the one version comes from: a row of a take, his own idea, or nowhere, when it is new. */
export type Source = { seat: string; row: Row } | "idea" | undefined;

/** One row of the one version. `group` is the part or the scene it is in, in order. */
export type VersionRow = { key: string; group: number; row: number; length: number; kind: "title" | "line" | "quiet"; from: Source };

type Group = { id: string; name: string; lines: readonly Line[] };

/** So short that anybody would write it. It says nothing about where it is from. */
const TOO_SHORT = 12;

/**
 * Where lines come from. What says so itself is right. For anything else only the same words count, first in his
 * idea and then in the takes, and a line that was changed on the way has no source.
 */
function finder({ seats }: Hold, idea: string): (line: Line) => (part: number) => Source {
  const his = ` ${plain(idea)} `;
  const takes = seats.filter(({ state }) => state === "done").map(({ id, lines }) => ({ id, rows: rowsOf(lines), lines: lines.map((line) => ({ id: line.id, words: plain(wordsIn(line)) })) }));
  return (line) => {
    const words = plain(wordsIn(line));
    const isHis = line.from === "owner" || (!line.from && words.length >= TOO_SHORT && his.includes(` ${words} `));
    const take = takes.find((one) => (!line.from || one.id === line.from) && one.lines.some((other) => other.words === words));
    if (isHis || !take || !words) return () => (isHis ? "idea" : undefined);
    const same = take.lines.find((other) => other.words === words);
    const rows = take.rows.filter((row) => row.line === same?.id);
    return (part) => {
      const row = rows[Math.min(rows.length - 1, Math.floor(part * rows.length))];
      return row && { seat: take.id, row };
    };
  };
}

function versionOf(groups: readonly Group[], hold: Hold, idea: string): VersionRow[] {
  const find = finder(hold, idea);
  const rows: VersionRow[] = [];
  let row = 0;
  for (const [group, { id, name, lines }] of groups.entries()) {
    if (group > 0) row += 1;
    if (name) rows.push({ key: id, group, row: row++, length: name.length, kind: "title", from: undefined });
    for (const line of lines) {
      const source = find(line);
      const words = wrap(wordsIn(line));
      for (const [index, text] of words.entries()) rows.push({ key: `${line.id}/${index}`, group, row: row++, length: text.length, kind: line.text ? "line" : "quiet", from: source(index / words.length) });
    }
  }
  return rows;
}

/** A scene that was cut, by the keys of its rows. The same lines are the same scene. */
export type Piece = { id: string; title: number; rows: readonly string[]; again: boolean };

export function piecesOf(hold: Hold, version: readonly VersionRow[]): Piece[] {
  const keys = new Map<string, string[]>();
  for (const { key, kind } of version) if (kind !== "title") {
    const line = key.slice(0, key.lastIndexOf("/"));
    keys.set(line, [...(keys.get(line) ?? []), key]);
  }
  return (hold.editor?.version?.scenes ?? []).map(({ title, lines, again = false }) => ({ id: lines.join(), again, title: title.length, rows: lines.flatMap((id) => keys.get(id) ?? []) }));
}

/** The editor's version, as far as it is. */
export function madeSoFar(hold: Hold, idea: string): VersionRow[] {
  const { parts = [], lines = [] } = hold.editor?.version ?? {};
  return versionOf(parts.map(({ id, name }) => ({ id, name, lines: lines.filter(({ part }) => part === id) })), hold, idea);
}

/**
 * The scenes that landed, in the order of the script. A row that was in the script already keeps its key, so it goes
 * on from where it stands. The first scene of a part has the part's title.
 */
export function landedIn(store: Reader, scenes: readonly EntityOf<"scene">[], hold: Hold, idea: string): VersionRow[] {
  const written = new Map(hold.editor?.version?.lines.map((line) => [line.id, line]));
  const used = new Set<string>();
  const once = (id: string | undefined, other: string): string => {
    if (!id || used.has(id)) return other;
    used.add(id);
    return id;
  };
  const groups = scenes.map((scene): Group => {
    const beats = beatsOf(store, scene).map(({ id, data: { line, action, speaker, from } }) => ({ id, line, action, speaker, was: from && written.get(from.lineId) }));
    return {
      id: once(beats.find(({ was }) => was?.part)?.was?.part, scene.id),
      name: scene.data.title,
      lines: beats.map(({ id, line, action, speaker, was }): Line => ({ id: once(was?.id, id), text: line, ...(action && { action }), ...(speaker && { speaker }), ...(was?.from && { from: was.from }) })),
    };
  });
  return versionOf(groups, hold, idea);
}
