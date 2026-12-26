import { useEffect, useMemo } from "react";
import { Question } from "../../clearing/Question";
import { productOf } from "../../products/products";
import type { EntityOf } from "../../protocol";
import { useCommands } from "../../shell/commands";
import { moveTo, useSpot } from "../../shell/router";
import { inCorner } from "../../splicey/ground";
import { useSelect, useStore } from "../../store";
import { Button } from "../../ui";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { BatchExport } from "./BatchExport";
import { Choice } from "./Choice";
import { GUEST_PAGE, limitsFor, useChoices } from "./choices";
import { clearScores, fixesFor, musicIn } from "./fixes";
import { Tray } from "./Tray";
import type { Batch } from "./use-batch-export";
import { type Export, useExport } from "./use-export";
import { WaysOut } from "./WaysOut";

type ExportBarProps = { desk: Desk; cut: Cut; cuts: readonly Cut[]; /** The same for several cuts of the film at once. */ batch: Batch; onCut: (id: string) => void };

/** One button. It says what it will make, and what is in the way. The files arrive here while he works. */
export function ExportBar({ desk, cut, cuts, batch, onCut }: ExportBarProps) {
  const choices = useChoices();
  const limits = useMemo(() => limitsFor(cut, cuts), [cut, cuts]);
  const made = useExport(desk, cut, choices, limits);
  const { job, problems, isChecking, start, makePage, leave } = made;
  // He asked for it right after he approved the cut, in Review.
  const isAsked = useSpot((at) => at.open === GUEST_PAGE);
  const wanted = useSpot((at) => at.cut);
  const isHere = useSelect((each) => each.hasProject(cut.projectId ?? ""));
  const { isOpen: isBatch, close } = batch;
  useEffect(() => {
    // Until the film is here, this may be another cut than the one he approved.
    if (!isAsked || !isHere) return;
    moveTo({ open: undefined });
    if (limits.isApproved && (wanted === undefined || wanted === cut.id)) {
      // The page is of this cut alone.
      close();
      makePage();
    }
  }, [isAsked, isHere, wanted, cut.id, limits.isApproved, makePage, close]);
  const openBatch = () => {
    // Or this one would still start by itself once its rights are clear.
    leave();
    batch.open();
  };
  const isRunning = job?.data.status === "queued" || job?.data.status === "running";
  useCommands([
    // It does what the button on screen does.
    { id: "export", title: isBatch ? "Export the chosen cuts" : `Export ${cut.data.name}`, group: "Publishing", keys: "mod+e", words: "render ship download file master", run: () => (isBatch ? batch.start() : start()) },
    ...(batch.items.length > 1 && !isBatch ? [{ id: "export-several", title: "Export several cuts at once", group: "Publishing", words: "batch all versions shorts everything", run: openBatch }] : []),
  ]);
  if (isBatch) {
    return (
      <footer className="export" ref={inCorner}>
        <BatchExport desk={desk} batch={batch} cuts={cuts} choices={choices} onCut={onCut} />
      </footer>
    );
  }
  return (
    <footer className="export" ref={inCorner}>
      {problems.length > 0 && <Problems desk={desk} made={made} />}
      {job?.data.status === "succeeded" && <Tray key={job.id} job={job} />}
      {job?.data.status === "failed" && <p className="export-failed">{job.data.error}</p>}
      {isRunning && job && <Progress job={job} />}
      {!isRunning && problems.length === 0 && <Choice choices={choices} limits={limits} name={cut.data.name} />}
      {!isRunning && problems.length === 0 && (
        <Button look="primary" keys="mod+e" disabled={isChecking} onClick={() => start()}>
          Export
        </Button>
      )}
      {batch.items.length > 1 && problems.length === 0 && (
        <Button look="quiet" className="export-several" onClick={openBatch}>
          Several at once
        </Button>
      )}
    </footer>
  );
}

/** What waits for his word before it can go out, as one question. */
function Problems({ desk, made }: { desk: Desk; made: Export }) {
  const store = useStore();
  const { edit } = desk;
  const workspace = useSelect((each) => productOf(each, each.get("project", desk.cut?.projectId ?? ""))?.kit);
  const music = useMemo(() => edit && musicIn(edit), [edit]);
  return (
    <>
      <Question
        title="Before everyone sees it"
        problems={made.problems}
        {...(music && { music })}
        {...(workspace && { workspace })}
        onCleared={(ids) => clearScores(desk, ids)}
        waysOut={(problem) => <WaysOut fixes={fixesFor(store, desk, problem)} />}
      />
      <div className="problems-end">
        {!made.isForGuests && (
          <Button look="quiet" onClick={() => made.start("private")}>
            Make it for private review
          </Button>
        )}
        <Button look="quiet" onClick={made.leave}>
          Not now
        </Button>
      </div>
    </>
  );
}

function Progress({ job: { data } }: { job: EntityOf<"job"> }) {
  const { fraction = 0, message } = data.progress ?? {};
  const words = data.status === "queued" ? "Waiting for its turn" : (message ?? "Starting").replace(/^[\w@.+-]+: /u, "");
  return (
    <div className="export-progress">
      <p>
        <span>{words}</span>
        <span className="data">{Math.round(fraction * 100)}%</span>
      </p>
      <progress value={fraction} max={1} aria-label="Making the files" />
    </div>
  );
}
