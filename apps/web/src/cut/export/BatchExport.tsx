import { useMemo } from "react";
import { listed, Question } from "../../clearing/Question";
import { productOf } from "../../products/products";
import type { ExportProblem } from "../../protocol";
import { useSelect, useStore } from "../../store";
import { formatLength } from "../../story/length";
import { Button } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Check } from "../../ui/icons";
import { is } from "../../ui/is";
import type { Desk } from "../desk";
import { type Cut, lengthOf } from "../edit/shots";
import { isShort, labelOf } from "../family/names";
import { useEdit } from "../use-desk";
import { type Choices, nameOf, planFor } from "./choices";
import { Choice } from "./Choice";
import { clearScores, clearScoresIn, fixesFor, keepsClaim, musicIn } from "./fixes";
import { TrayOf } from "./Tray";
import type { Batch, BatchItem, Blocked } from "./use-batch-export";
import { WaysOut } from "./WaysOut";

type BatchExportProps = { desk: Desk; batch: Batch; /** Every cut of the project. */ cuts: readonly Cut[]; choices: Choices; onCut: (id: string) => void };

/** Several cuts of the film with one press. Each says how far it is, and all their files arrive in one list. */
export function BatchExport({ desk, batch, cuts, choices, onCut }: BatchExportProps) {
  const { items, blocked, isChecking, isRunning, made } = batch;
  const [film] = items;
  const chosen = items.filter(({ isChosen }) => isChosen);
  const plan = planFor(choices, chosen.map(({ cut }) => cut), cuts);
  const names = useSelect((each) => made.map(({ data }) => each.get("cut", String(data.input.cutId))?.data.name ?? "a cut that is gone"));
  const done = made.flatMap((job, index) => (job.data.status === "succeeded" ? [{ job, name: names[index] ?? "" }] : []));
  const isAll = chosen.length === items.length;
  const isAsking = blocked.length > 0;
  const hasDraft = chosen.some(({ cut }) => cut.data.status !== "approved");
  return (
    <>
      {isAsking && (
        <div className="batch-problems">
          {blocked.map((each) => (
            <Problems key={each.cuts.map(({ id }) => id).join()} desk={desk} blocked={each} onCut={onCut} />
          ))}
        </div>
      )}
      {isAsking && <NextSteps batch={batch} choices={choices} />}
      {!isAsking && (
        <section className="batch" aria-label="Export several cuts">
          <header>
            <h3>Several at once</h3>
            {!isRunning && (
              <Button look="quiet" disabled={isChecking} onClick={() => batch.chooseAll(!isAll)}>
                {isAll ? "Select none" : "Select all"}
              </Button>
            )}
          </header>
          <ul>
            {film && items.map((item) => <Row key={item.cut.id} item={item} label={isShort(item.cut) ? formatLength(lengthOf(item.cut.data), item.cut.data.format.fps) : labelOf(item.cut, film.cut)} isFixed={isRunning || isChecking} onToggle={() => batch.toggle(item.cut.id)} />)}
          </ul>
        </section>
      )}
      {done.length > 0 && !isAsking && <TrayOf made={done} />}
      {!isRunning && !isAsking && chosen.length > 0 && <Choice choices={choices} limits={plan.limits} name={nameOf(plan)} disabled={isChecking} />}
      {!isRunning && !isAsking && hasDraft && plan.files.includes("page") && <p className="batch-hint">Only an approved cut gets a page for guests.</p>}
      {!isRunning && !isAsking && (
        <Button look="primary" keys="mod+e" disabled={isChecking || plan.going.length === 0} onClick={() => batch.start()}>
          {items.length === 1 ? "Export" : plan.going.length === items.length ? `Export all ${items.length}` : `Export ${plan.going.length} of ${items.length}`}
        </Button>
      )}
      {!isAsking && (
        <Button look="quiet" className="export-several" onClick={batch.close}>
          Only the one on screen
        </Button>
      )}
    </>
  );
}

function Row({ item: { cut, isChosen, job, refusal }, label, isFixed, onToggle }: { item: BatchItem; label: string; isFixed: boolean; onToggle: () => void }) {
  const failed = refusal ?? (job?.data.status === "failed" ? (job.data.error ?? "It didn’t work.") : undefined);
  const status = failed ? "Didn’t work" : job && statusOf(job.data);
  return (
    <li {...is("cut", cut.id, undefined, status)}>
      <BareButton type="button" role="checkbox" aria-checked={isChosen} aria-label={cut.data.name} disabled={isFixed} onClick={onToggle}>
        <Check />
        <span>{cut.data.name}</span>
        <small className={status ? undefined : "data"} data-failed={failed ? "" : undefined}>{status ?? label}</small>
      </BareButton>
      {job?.data.status === "running" && <progress value={job.data.progress?.fraction ?? 0} max={1} aria-label={`Making the files of ${cut.data.name}`} />}
      {failed && <p className="export-failed">{failed}</p>}
    </li>
  );
}

function statusOf({ status, progress }: NonNullable<BatchItem["job"]>["data"]): string {
  if (status === "queued") return "Waiting";
  if (status === "running") return `${Math.round((progress?.fraction ?? 0) * 100)}%`;
  return status === "succeeded" ? "Done" : "Stopped";
}

/** What waits for his word in these cuts. What is swapped for something else is swapped on the stage, so another cut is opened first. */
function Problems({ desk, blocked: { cuts, problems }, onCut }: { desk: Desk; blocked: Blocked; onCut: (id: string) => void }) {
  const store = useStore();
  // The desk gets another cut only after this has rendered.
  useEdit(desk);
  const workspace = useSelect((each) => productOf(each, each.get("project", cuts[0]?.projectId ?? ""))?.kit);
  const music = useMemo(() => new Set(cuts.flatMap(({ data }) => [...musicIn(data)])), [cuts]);
  const isHere = cuts.some(({ id }) => id === desk.cut?.id);
  /** Its score says that it isn't cleared, and an approved cut stays as it is. Saying yes to the file here would change nothing. */
  const isLocked = ({ id }: ExportProblem) => !isHere && cuts.some((cut) => keepsClaim(cut, id));
  const asked = problems.map((problem) => (isLocked(problem) ? { ...problem, code: "approved_score", message: lockedLine(cuts, problem) } : problem));
  return (
    <Question
      title={`Before everyone sees ${listed(cuts.map(({ data }) => data.name))}`}
      problems={asked}
      music={music}
      {...(workspace && { workspace })}
      onCleared={(ids) => {
        for (const cut of cuts) {
          if (cut.id === desk.cut?.id) clearScores(desk, ids);
          else clearScoresIn(store, cut, ids);
        }
      }}
      waysOut={(problem) => {
        const open = (isLocked(problem) ? cuts : cuts.slice(0, 1)).map(({ id, data }) => ({ label: `Open ${data.name}`, run: () => onCut(id) }));
        return <WaysOut fixes={isHere || problem.kind !== "asset" ? fixesFor(store, desk, problem) : open} />;
      }}
    />
  );
}

/** Why there is nothing to say yes to, and where there is. */
const lockedLine = (cuts: readonly Cut[], { id }: ExportProblem): string => {
  const [first] = cuts;
  const score = first?.data.mix.scores.find(({ assetId }) => assetId === id)?.name ?? "The score";
  const names = listed(cuts.map(({ data }) => data.name));
  return cuts.length === 1 ? `“${score}” isn’t cleared in ${names}, which is approved and stays as it is. Open it and say yes there, and that makes a new version.` : `“${score}” isn’t cleared in ${names}, which are approved and stay as they are. Open each and say yes there, and that makes a new version.`;
};

function NextSteps({ batch, choices: { audience, files } }: { batch: Batch; choices: Choices }) {
  const { free } = batch;
  // There is no page for guests in a private review.
  const isPrivateToo = audience === "public" && files.some((kind) => kind !== "page");
  return (
    <>
      {free.length > 0 && <p className="batch-hint">Nothing is made yet. {listed(free.map(({ data }) => data.name))} could go out now.</p>}
      <div className="problems-end">
        {free.length > 0 && <Button onClick={batch.leaveOut}>{free.length === 1 ? "Export that one" : `Export those ${free.length}`}</Button>}
        {isPrivateToo && (
          <Button look="quiet" disabled={batch.isChecking} onClick={() => batch.start("private")}>
            Make all for private review
          </Button>
        )}
        <Button look="quiet" onClick={batch.leave}>
          Not now
        </Button>
      </div>
    </>
  );
}
