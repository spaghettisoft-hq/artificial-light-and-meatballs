import "./qa.css";
import { openScene } from "../script/open";
import type { InspectFinding } from "../protocol";
import { useCommands } from "../shell/commands";
import { same, useSelect, useStore } from "../store";
import { isLocked, type Scene } from "../story/read";
import { setStatus } from "../story/scenes";
import { Button } from "../ui";
import { does } from "../ui/is";
import { behindIn, canCheck, check, type Checked, checkedOf, checksOf, eyesHere, findingsOf, fix, fixBehind, isFixing, toCheck } from "./qa";

const FREE = "Looks at the stills on this computer. It costs nothing and changes nothing.";
/** A color alone says nothing to somebody who can't tell them apart. */
const WORDS: Record<InspectFinding["severity"], string> = { error: "Fix", warn: "Look", info: "Note" };

/** A note asks nothing of him. */
const toSeeTo = (findings: readonly InspectFinding[]): number => findings.filter(({ severity }) => severity !== "info").length;

/** What is in the way of shooting a scene, and one press for each. It is one quiet line until there is something to say. */
export function PreShootQa({ scene }: { scene: Scene }) {
  const store = useStore();
  const isShown = useSelect((each) => canCheck(each, scene));
  const checked = useSelect((each) => checkedOf(each, scene), same);
  const behind = useSelect((each) => behindIn(each, scene), same);
  const findings = useSelect((each) => findingsOf(each, scene), same);
  const eyes = useSelect(eyesHere, same);
  const locked = isLocked(scene);
  if (!isShown || !scene.projectId) return null;
  const run = (provider?: string) => check(store, scene.projectId ?? "", [scene], provider);
  const count = toSeeTo(findings) + (behind?.count ?? 0);
  const canLook = eyes && checked.type === "done" && checked.lookedBy === undefined;
  return (
    <section className="qa" aria-label="Before the shoot">
      <p className="qa-news" role="status">
        {newsOf(checked, count)}
        {checked.type !== "checking" && (
          <Button look="quiet" onClick={() => run()} {...does(FREE)}>
            {checked.type === "never" ? "Check it before the shoot" : checked.type === "failed" ? "Try again" : "Check it again"}
          </Button>
        )}
        {canLook && (
          <Button look="quiet" onClick={() => run(eyes.id)} {...does(`Has the model in ${eyes.label}, on this computer, hold each still against its frame in 3D and the first still. It costs nothing.`)}>
            Have {eyes.label} look too
          </Button>
        )}
      </p>
      {(behind || findings.length > 0) && (
        <ul className="qa-list" aria-label="What to see to">
          {behind && (
            <li data-severity="warn">
              <span className="qa-word">{WORDS.warn}</span>
              <p>{behind.words}</p>
              <Button look="quiet" disabled={locked || behind.isBusy} onClick={() => fixBehind(store, scene)}>{behind.label}</Button>
            </li>
          )}
          {findings.map((finding) => <Finding key={finding.id} finding={finding} locked={locked} />)}
        </ul>
      )}
      {locked && (behind || findings.some((one) => one.fix)) && (
        <p className="qa-news">
          This scene is approved, so nothing in it changes.
          <Button look="quiet" onClick={() => setStatus(store, [scene.id], "revise")}>Set it to Revise</Button>
        </p>
      )}
    </section>
  );
}

function newsOf(checked: Checked, count: number): string {
  switch (checked.type) {
    case "never":
      return "";
    case "checking":
      return `Checking ${Math.round(checked.fraction * 100)}%`;
    case "failed":
      return checked.words;
    case "old":
      return "This scene has changed since it was checked.";
    case "done":
      return count === 0 ? "Nothing is in the way of the shoot." : `${count === 1 ? "1 thing" : `${count} things`} to see to before the shoot.`;
    default: {
      const _exhaustive: never = checked;
      return _exhaustive;
    }
  }
}

function Finding({ finding, locked }: { finding: InspectFinding; locked: boolean }) {
  const store = useStore();
  const { severity, message, fix: way } = finding;
  const isUnderWay = useSelect((each) => way !== undefined && isFixing(each, way));
  return (
    <li data-severity={severity}>
      <span className="qa-word">{WORDS[severity]}</span>
      <p>{message}</p>
      {way && <Button look="quiet" disabled={locked || isUnderWay} onClick={() => fix(store, way)}>{isUnderWay ? "On its way" : way.label}</Button>}
    </li>
  );
}

/** The same for the whole rough cut, as one button: it checks, says how much there is to see to, and goes to the first of it. */
export function CheckStills({ projectId }: { projectId: string }) {
  const store = useStore();
  const has = useSelect((each) => toCheck(each, projectId).length > 0);
  const eyes = useSelect(eyesHere, same);
  const { state, count, first } = useSelect((each) => {
    const checks = checksOf(each, projectId);
    const all = toCheck(each, projectId).map((scene) => {
      const checked = checkedOf(each, scene, checks);
      return { id: scene.id, type: checked.type, count: (behindIn(each, scene)?.count ?? 0) + toSeeTo(findingsOf(each, scene, checked)) };
    });
    const isOpen = all.some(({ type }) => type !== "done");
    return {
      state: all.some(({ type }) => type === "checking") ? "checking" : isOpen ? "open" : "done",
      count: all.reduce((sum, one) => sum + one.count, 0),
      first: all.find((one) => one.count > 0)?.id,
    };
  }, same);
  const run = (provider?: string) => check(store, projectId, toCheck(store, projectId), provider);
  useCommands(has ? [
    { id: "check-stills", title: "Check the stills before the shoot", group: "Scenes", words: "qa inspect continuity borders stale chain", run: () => run() },
    ...(eyes ? [{ id: "check-stills-here", title: `Have ${eyes.label} look at the stills`, group: "Scenes", words: "qa inspect continuity vision local", run: () => run(eyes.id) }] : []),
  ] : []);
  if (!has) return null;
  if (state === "done" && first !== undefined) return <Button look="quiet" onClick={() => openScene(first)} {...does("Opens the first scene with something to see to before the shoot.")}>{count} to see to</Button>;
  return <Button look="quiet" disabled={state === "checking"} onClick={() => run()} {...does(FREE)}>{state === "checking" ? "Checking" : state === "done" ? "Stills are fine" : "Check the stills"}</Button>;
}
