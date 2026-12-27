import "../../audio/audio.css";
import { useEffect, useRef, useState } from "react";
import { type Beats, SURE } from "../../../../../engines/audio/beat-sync.ts";
import { isGoing, startWork, type Work, workOf } from "../../crew/jobs";
import { usePlayerState } from "../../player";
import { type AudioInput, audioResult, type Mix } from "../../protocol";
import { type Store, useStore } from "../../store";
import { Button } from "../../ui";
import type { Desk } from "../desk";
import { cutOnBeats, movedCuts, tempoForEnd } from "../edit/beats";
import { addScore } from "../edit/mix";
import { type Edit, lengthOf } from "../edit/shots";

/** Closer than this the end is on the beat already. */
const THERE = 0.0005;

/** What he wished for, about the music that played and the film as long as it was then. */
type Wish = { what: "cuts" | "end"; scoreId: string; assetId: string; cutId: string; frames: number; /** The job that it waits for now. */ jobId?: string };

/** Whether the film still has that music in it, and the same length. Otherwise the answer is about something else by now. */
const isStill = (desk: Desk, edit: Edit | undefined, { scoreId, assetId, frames }: Wish): boolean =>
  edit !== undefined && lengthOf(edit) === frames && edit.mix.scores.some((one) => one.id === scoreId && one.assetId === assetId) && desk.player.getState().scoreId === scoreId;
const CHANGED = "The music or the length of the film changed meanwhile, so ALM left everything as it is. Press it once more for the film as it is now.";

const inputOf = ({ input }: Work): AudioInput => input as AudioInput;
const beatsOf = (work: Work): Beats | undefined => {
  const result = work.status === "succeeded" ? audioResult.safeParse(work.result).data : undefined;
  return result && "beatsSec" in result ? result : undefined;
};

/**
 * The music and the picture together, in one step each. It works with any music, whoever made it. The beats are found on this computer
 * for nothing, and once for each file. Whatever it does is one step on the cut, so undo takes it back, and an approved cut goes on in a
 * new version.
 */
export function BeatSync({ desk, mix, projectId }: { desk: Desk; mix: Mix; projectId: string }) {
  const store = useStore();
  const { scoreId } = usePlayerState(desk.player);
  const score = mix.scores.find(({ id }) => id === scoreId);
  const [wish, setWish] = useState<Wish>();
  const has = useRef<Wish>(undefined);
  const want = (next: Wish | undefined): void => {
    has.current = next;
    setWish(next);
  };

  useEffect(() => {
    const look = (): void => {
      const now = has.current;
      // What he wished for was about the cut he was looking at.
      if (!now || desk.cut?.id !== now.cutId) return;
      // Off the table first, because everybody hears of a change at once, and this too. Otherwise it would do it again and again.
      has.current = undefined;
      const isOver = !isStill(desk, desk.cut.data, now);
      if (isOver) store.say(CHANGED);
      const next = isOver ? undefined : step(store, desk, projectId, now);
      has.current = next;
      if (next !== now) setWish(next);
    };
    look();
    // An answer can be here before the file that it names.
    return store.subscribe(look);
  }, [store, desk, projectId, wish]);

  if (!score) return null;
  const ask = (what: Wish["what"]) => {
    const { cut } = desk;
    if (cut) want({ what, scoreId: score.id, assetId: score.assetId, cutId: cut.id, frames: lengthOf(cut.data) });
  };
  const isBusy = wish !== undefined && wish.cutId === desk.cut?.id;
  return (
    <section className="beat-sync" aria-label="On the beat">
      <Button look="quiet" disabled={isBusy} data-tip="Moves each cut onto the nearest beat. What is heard stays where it is" onClick={() => ask("cuts")}>
        Cut on the beat
      </Button>
      <Button look="quiet" disabled={isBusy} data-tip="Plays the music up to 4% faster or slower, at the same pitch" onClick={() => ask("end")}>
        End on the beat
      </Button>
      {isBusy && <p role="status">{wish.what === "cuts" ? "Listening for the beat" : "Fitting the music"}</p>}
    </section>
  );
}

/** Goes on with what he wished for as far as it can. The same wish is one that still waits. */
function step(store: Store, desk: Desk, projectId: string, wish: Wish): Wish | undefined {
  const works = workOf(store, "audio", projectId);
  const { assetId, jobId } = wish;
  const waited = jobId ? works.find(({ id }) => id === jobId) : undefined;
  // The server permanently refused this job and the outbox dropped it (after saying why); stop instead of hanging or looping.
  if (jobId && !waited) return undefined;
  if (waited && (waited.status === "failed" || waited.status === "cancelled")) {
    store.say(waited.error ?? "That was stopped, so nothing changed.");
    return undefined;
  }
  if (waited && inputOf(waited).does === "tempo") return land(store, desk, waited, wish);
  const known = works.filter((work) => {
    const input = inputOf(work);
    return input.does === "beats" && input.assetId === assetId;
  });
  const beats = known.map(beatsOf).find((found) => found !== undefined);
  if (!beats) {
    if (jobId) return wish;
    return { ...wish, jobId: known.find(isGoing)?.id ?? startWork(store, "audio", projectId, { does: "beats", assetId }) };
  }
  const name = desk.edit?.mix.scores.find((score) => score.assetId === assetId)?.name ?? "the music";
  if (beats.confidence < SURE) {
    store.say(`ALM hears no clear beat in ${name}, so nothing was moved.`);
    return undefined;
  }
  const { edit, fps } = desk;
  if (!edit || !isStill(desk, edit, wish)) {
    store.say(CHANGED);
    return undefined;
  }
  if (wish.what === "cuts") {
    const moved = movedCuts(edit, cutOnBeats(edit, beats, fps, desk.assetOf));
    if (moved > 0) desk.change("Cut on the beat", (now) => cutOnBeats(now, beats, fps, desk.assetOf));
    store.say(moved > 0 ? `${moved === 1 ? "One cut is" : `${moved} cuts are`} on the beat now.` : "Every cut is on a beat already, or too far from one.");
    return undefined;
  }
  const tempo = tempoForEnd(edit, beats, fps);
  if (tempo === undefined || Math.abs(tempo - 1) < THERE) {
    store.say(tempo === undefined ? `${name} would have to change more than anybody should hear, so it stays.` : "The film ends on a beat already.");
    return undefined;
  }
  return { ...wish, jobId: startWork(store, "audio", projectId, { does: "tempo", assetId, tempo }) };
}

/** Puts the music that plays a little faster or slower under the film. The one before stays on the list. */
function land(store: Store, desk: Desk, work: Work, wish: Wish): Wish | undefined {
  const result = work.status === "succeeded" ? audioResult.safeParse(work.result).data : undefined;
  if (!result) return wish;
  const made = "assetId" in result ? store.get("asset", result.assetId) : undefined;
  // Its file is on its way here.
  if (!made) return wish;
  if (!isStill(desk, desk.edit, wish)) {
    store.say(CHANGED);
    return undefined;
  }
  desk.change("End on the beat", (edit) => addScore(edit, made.id, made.data));
  const added = desk.edit?.mix.scores.find(({ assetId }) => assetId === made.id);
  if (added) desk.player.setScore(added.id);
  return undefined;
}
