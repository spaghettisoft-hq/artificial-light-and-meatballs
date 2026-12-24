import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { useEdit } from "../use-desk";
import { Faders, Loudness } from "./Faders";
import { Scores } from "./Scores";
import { SoundCheck } from "./SoundCheck";
import { Stops } from "./Stops";

/** The same film, by ear. */
export function Listening({ desk, cut, projectId, isPhone }: { desk: Desk; cut: Cut; projectId: string; isPhone: boolean }) {
  const mix = useEdit(desk)?.mix ?? cut.data.mix;
  const isLocked = cut.data.status === "approved";
  const scores = <Scores desk={desk} mix={mix} projectId={projectId} isLocked={isLocked} canChange={!isPhone} />;
  if (isPhone) return scores;
  return (
    <div className="listening">
      {scores}
      <Faders desk={desk} mix={mix} />
      {mix.scores.length > 0 && <Stops desk={desk} mix={mix} />}
      <Loudness desk={desk} mix={mix} />
      <SoundCheck desk={desk} cut={cut} />
    </div>
  );
}
