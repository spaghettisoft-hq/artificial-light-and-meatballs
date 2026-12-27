import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { useEdit } from "../use-desk";
import { BeatSync } from "./BeatSync";
import { Faders, Loudness } from "./Faders";
import { MakeSound } from "./MakeSound";
import { Scores } from "./Scores";
import { SoundCheck } from "./SoundCheck";
import { Stops } from "./Stops";

/** The same film, by ear. */
export function Listening({ desk, cut, projectId, isPhone }: { desk: Desk; cut: Cut; projectId: string; isPhone: boolean }) {
  const mix = useEdit(desk)?.mix ?? cut.data.mix;
  const isLocked = cut.data.status === "approved";
  const scores = <Scores desk={desk} mix={mix} projectId={projectId} isLocked={isLocked} canChange={!isPhone} />;
  // He can't add one here, so without music there is nothing to press.
  if (isPhone) return mix.scores.length > 0 ? scores : <p className="shot-hint">There is no music in this cut yet.</p>;
  return (
    <div className="listening">
      {scores}
      <BeatSync key={cut.id} desk={desk} mix={mix} projectId={projectId} />
      <MakeSound desk={desk} projectId={projectId} />
      <Faders desk={desk} mix={mix} />
      {mix.scores.length > 0 && <Stops desk={desk} mix={mix} />}
      <Loudness desk={desk} mix={mix} />
      <SoundCheck desk={desk} cut={cut} />
    </div>
  );
}
