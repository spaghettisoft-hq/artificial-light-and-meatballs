import { useEffect, useState } from "react";
import { useSelect, useStore } from "../store";
import { type FieldChange, type Moment, putBack, sceneHistory } from "../story/history";
import { beatsOf, isLocked, type Scene } from "../story/read";
import { STATUS_NAMES } from "../story/scene-actions";
import { Button, Skeleton } from "../ui";
import { pictureOf } from "../projects/film-facts";

type Past = { moments: Moment[] } | "away" | null;

/** Everything that happened to a scene, with what it said before. Putting something back is one press. */
export function History({ scene }: { scene: Scene }) {
  const store = useStore();
  const [past, setPast] = useState<Past>(null);
  // Every write to the scene or its lines raises one of these.
  const version = useSelect((each) => {
    const now = each.get("scene", scene.id);
    return now ? [now, ...beatsOf(each, now)].map(({ rev }) => rev).join() : "";
  });
  const waiting = useSelect((each) => each.waitingCount > 0);
  useEffect(() => {
    // The studio only knows what has reached it.
    if (waiting) return undefined;
    let isGone = false;
    sceneHistory(store, scene).then(
      (moments) => !isGone && setPast({ moments }),
      () => !isGone && setPast((old) => old ?? "away"),
    );
    return () => {
      isGone = true;
    };
    // `scene` is a new object for every write, which `version` already says.
  }, [store, scene.id, version, waiting]);

  if (past === null) return <Skeleton height="120px" />;
  if (past === "away") return <p className="history-none">History is kept in the studio, and it cannot be reached right now.</p>;
  if (past.moments.length === 0) return <p className="history-none">Nothing has changed here yet.</p>;
  return (
    <ol className="history">
      {past.moments.map((moment) => (
        <li key={moment.changeId}>
          <p className="history-who">
            <strong>{moment.label}</strong>{" "}
            <span>
              {moment.author.name}, <time dateTime={moment.at}>{ago(moment.at)}</time>
            </span>
          </p>
          {hadWords(moment) &&
            moment.changes.map((change) => <Difference key={`${change.id}:${change.field}`} change={change} isAlone={moment.changes.length === 1} />)}
          {!isLocked(scene) && hadWords(moment) && (
            <Button look="quiet" onClick={() => putBack(store, scene, moment)}>
              Put this back
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Something was there before. The step that made the scene has nothing to compare or put back. */
const hadWords = ({ changes }: Moment) => changes.some(({ before }) => before !== null);

const statusName = (value: string | null) => (value === "open" || value === "revise" || value === "approved" ? STATUS_NAMES[value] : value);

function Difference({ change, isAlone }: { change: FieldChange; isAlone: boolean }) {
  const { field, label, before, after } = change;
  const store = useStore();
  if (field === "frameAssetId") {
    const [old, now] = [before, after].map((id) => pictureOf(store, id ?? undefined));
    return (
      <div className="history-pictures">
        {old && <img src={old} alt="Before" />}
        {now && <img src={now} alt="After" />}
      </div>
    );
  }
  const [old, now] = field === "status" ? [statusName(before), statusName(after)] : [before, after];
  return (
    <p className="history-words" data-status={field === "status" ? "" : undefined}>
      {!isAlone && <small>{label}</small>}
      {old && <del>{old}</del>}
      {now && <ins>{now}</ins>}
    </p>
  );
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });

function ago(at: string): string {
  const minutes = Math.round((Date.parse(at) - Date.now()) / 60_000);
  if (minutes > -1) return "just now";
  if (minutes > -60) return relative.format(minutes, "minute");
  if (minutes > -60 * 24) return relative.format(Math.round(minutes / 60), "hour");
  return new Date(at).toLocaleDateString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
