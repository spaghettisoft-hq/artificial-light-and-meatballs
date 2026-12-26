import { useEffect, useMemo, useRef, useState } from "react";
import { Question } from "../../clearing/Question";
import { productOf } from "../../products/products";
import type { EntityOf } from "../../protocol";
import { useCommands } from "../../shell/commands";
import { moveTo, useSpot } from "../../shell/router";
import { inCorner } from "../../splicey/ground";
import { useSelect, useStore } from "../../store";
import { Button, Popover, SegmentedControl } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Check, ChevronDown } from "../../ui/icons";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { familyOf, shapeOf } from "../family/names";
import { type Audience, type Choices, choose, filesFor, GUEST_PAGE, type Limits, offered, sentenceFor, useChoices } from "./choices";
import { clearScores, fixesFor, musicIn } from "./fixes";
import { Tray } from "./Tray";
import { type Export, useExport } from "./use-export";

/** One button. It says what it will make, and what is in the way. The files arrive here while he works. */
export function ExportBar({ desk, cut, cuts }: { desk: Desk; cut: Cut; cuts: readonly Cut[] }) {
  const choices = useChoices();
  const limits = useMemo<Limits>(() => {
    const framed = familyOf(cut, cuts).flatMap(({ data }) => (data.targetFrames === cut.data.targetFrames ? [shapeOf(data.format)] : []));
    return { framed, isApproved: cut.data.status === "approved" };
  }, [cut, cuts]);
  const made = useExport(desk, cut, choices, limits);
  const { job, problems, isChecking, start, makePage } = made;
  // He asked for it right after he approved the cut, in Review.
  const isAsked = useSpot((at) => at.open === GUEST_PAGE);
  const wanted = useSpot((at) => at.cut);
  const isHere = useSelect((each) => each.hasProject(cut.projectId ?? ""));
  useEffect(() => {
    // Until the film is here, this may be another cut than the one he approved.
    if (!isAsked || !isHere) return;
    moveTo({ open: undefined });
    if (limits.isApproved && (wanted === undefined || wanted === cut.id)) makePage();
  }, [isAsked, isHere, wanted, cut.id, limits.isApproved, makePage]);
  const isRunning = job?.data.status === "queued" || job?.data.status === "running";
  useCommands([{ id: "export", title: `Export ${cut.data.name}`, group: "Publishing", keys: "mod+e", words: "render ship download file master", run: () => start() }]);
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
    </footer>
  );
}

/** What it will make, in one line. A press on it changes that. */
function Choice({ choices, limits, name }: { choices: Choices; limits: Limits; name: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { audience, burn } = choices;
  const made = filesFor(choices, limits);
  return (
    <>
      <BareButton ref={button} type="button" className="export-choice" aria-haspopup="dialog" aria-expanded={open} onPointerDown={(event) => open && event.preventDefault()} onClick={() => setOpen((was) => !was)}>
        {sentenceFor(choices, limits, name)}
        <ChevronDown />
      </BareButton>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label="What to make" side="top" className="export-menu">
        <SegmentedControl<Audience>
          label="Who it is for"
          value={audience}
          options={[
            { value: "public", label: "For everyone" },
            { value: "private", label: "Private review" },
          ]}
          onChange={(next) => choose({ audience: next })}
        />
        <ul>
          {offered(audience, limits).map(({ kind, label, detail }) => {
            const isOn = made.includes(kind);
            return (
              <li key={kind}>
                <BareButton type="button" role="checkbox" aria-checked={isOn} onClick={() => choose({ files: isOn ? made.filter((each) => each !== kind) : [...made, kind] })}>
                  <Check />
                  <span>{label}</span>
                  <small>{detail}</small>
                </BareButton>
              </li>
            );
          })}
          <li className="export-burn">
            <BareButton type="button" role="checkbox" aria-checked={burn} onClick={() => choose({ burn: !burn })}>
              <Check />
              <span>Captions on the picture</span>
            </BareButton>
          </li>
        </ul>
      </Popover>
    </>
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
        waysOut={(problem) =>
          fixesFor(store, desk, problem).map((fix) =>
            "href" in fix ? (
              <a key={fix.label} href={fix.href}>
                {fix.label}
              </a>
            ) : (
              <BareButton key={fix.label} type="button" onClick={fix.run}>
                {fix.label}
              </BareButton>
            ),
          )
        }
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
