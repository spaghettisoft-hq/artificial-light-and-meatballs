import type { ExportProblem } from "../../protocol";
import { pageHref } from "../../shell/router";
import type { Store } from "../../store";
import { saveEdit } from "../actions";
import type { Desk } from "../desk";
import { chooseScore } from "../edit/mix";
import { remove } from "../edit/moves";
import { type Cut, type Edit, shotsOf } from "../edit/shots";

/** One way out, in one click. */
export type Fix = { label: string } & ({ run: () => void } | { href: string });

/** The ways to get one problem out of the way, the best first. That we may use it after all is asked beside them. */
export function fixesFor(store: Store, desk: Desk, { kind, id }: ExportProblem): Fix[] {
  const { edit } = desk;
  if (!edit || !id) return [];
  if (kind === "character") return [{ label: `Open ${store.get("character", id)?.data.name ?? "them"}`, href: pageHref("cast", id) }];
  if (kind !== "asset") return [];
  const own: Fix[] = [];
  const active = edit.mix.scores.find((score) => score.id === edit.mix.activeScoreId);
  if (active?.assetId === id) {
    const cleared = edit.mix.scores.find((score) => score !== active && store.get("asset", score.assetId)?.data.rights === "cleared");
    if (cleared) own.push({ label: `Use ${cleared.name} instead`, run: () => play(desk, cleared.id, `Switch to ${cleared.name}`) });
    own.push({ label: "No music", run: () => play(desk, null, "Turn the music off") });
  }
  const shot = shotsOf(edit).find(({ section }) => isShown(section, id));
  if (shot) {
    own.push({
      label: "Show me",
      run: () => {
        desk.player.pause();
        desk.player.seek(shot.was.at);
      },
    });
    if (edit.sections.length > 1) own.push({ label: "Take it out", run: () => desk.change("Take out a shot", (each) => withoutFile(each, id), shot.was.at) });
  }
  const heard = edit.mix.tracks.flatMap(({ clips }) => clips).find(({ assetId }) => assetId === id);
  if (heard && !shot) own.push({ label: "Play it", run: () => desk.player.playFrom(heard.at) });
  return own;
}

const isShown = (section: Edit["sections"][number], id: string): boolean => (section.type === "card" ? section.background === id || section.logoAssetId === id : section.assetId === id);

const withoutFile = (edit: Edit, id: string): Edit => edit.sections.filter((section) => isShown(section, id)).reduce((left, section) => remove(left, section.id), edit);

function play(desk: Desk, scoreId: string | null, label: string): void {
  desk.player.setScore(scoreId);
  desk.change(label, (edit) => chooseScore(edit, scoreId));
}

/** A score can say of itself that it isn't cleared. When its file is, so is the score. */
export function clearScores(desk: Desk, ids: readonly string[]): void {
  const isClaimed = desk.edit?.mix.scores.some((score) => ids.includes(score.assetId) && score.rights !== "cleared");
  if (isClaimed) desk.change("Mark the score cleared", (edit) => withCleared(edit, ids));
}

const withCleared = (edit: Edit, ids: readonly string[]): Edit => ({ ...edit, mix: { ...edit.mix, scores: edit.mix.scores.map((score) => (ids.includes(score.assetId) ? { ...score, rights: "cleared" as const } : score)) } });

/** The same in a cut that isn't on the table. An approved one stays as it is, and he decides about its next version when he opens it. */
export function clearScoresIn(store: Store, cut: Cut, ids: readonly string[]): void {
  const isClaimed = cut.data.mix.scores.some((score) => ids.includes(score.assetId) && score.rights !== "cleared");
  if (isClaimed && cut.data.status !== "approved") saveEdit(store, cut, "Mark the score cleared", withCleared(cut.data, ids));
}

/** Whether this file waits for a word that only the cut itself can take, because its score says it isn't cleared and it is approved. */
export const keepsClaim = ({ data: { status, mix } }: Cut, fileId: string | null): boolean =>
  status === "approved" && mix.scores.some(({ id, assetId, rights }) => id === mix.activeScoreId && assetId === fileId && rights !== "cleared");

/** Everything a cut plays as music. */
export const musicIn = ({ mix }: Edit): Set<string> => new Set([...mix.scores.map(({ assetId }) => assetId), ...mix.tracks.flatMap(({ role, clips }) => (role === "music" ? clips.map(({ assetId }) => assetId) : []))]);
