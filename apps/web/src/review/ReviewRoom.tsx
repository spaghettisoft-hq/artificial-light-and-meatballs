import "./review.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyReview, Premiere } from "../art";
import { useProjectFilm } from "../player";
import { useCommands } from "../shell/commands";
import { moveTo, useSpot } from "../shell/router";
import { inCorner } from "../splicey/ground";
import { useEntity, useSelect, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { countNotes, explainDismissal, explainUnfinished, followUp, sendNotes } from "./actions";
import { Changes } from "./Changes";
import { Composer } from "./Composer";
import { CutBar, type View } from "./CutBar";
import { Finish } from "./Finish";
import { Log } from "./Log";
import { NoteList } from "./NoteList";
import { Panel } from "./Panel";
import { useComposer } from "./use-composer";
import { useFindings } from "./use-findings";
import { useReview } from "./use-review";
import { useStageParts } from "./use-stage-parts";
import { useTypeToNote } from "./use-type-to-note";
import { earlierCut, useVersus } from "./use-versus";
import { Verdict } from "./Verdict";
import { WhyNot } from "./WhyNot";

const GROUP = "Review";
const viewIn = (view: string | undefined): View => (view === "log" || view === "compare" ? view : "notes");
const setView = (view: View) => moveTo({ view: view === "notes" ? undefined : view });
const watch = (cutId: string | undefined) => moveTo({ cut: cutId, note: undefined });

/** Watch, say what is wrong, and see it done. */
export default function ReviewRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const projectFilm = useProjectFilm(projectId);
  const { player } = projectFilm;
  const review = useReview(projectFilm);
  const { film, groups, selected, open } = review;
  const composer = useComposer(projectId, player);
  const findings = useFindings(review);
  const title = useEntity("project", projectId)?.data.title;
  const cuts = useCuts(projectId);
  const cutId = useSpot((at) => at.cut);
  const cut = cuts.find(({ id }) => id === cutId);
  const view = viewIn(useSpot((at) => at.view));
  const [isScreening, setScreening] = useState(false);
  const [isPremiere, setPremiere] = useState(false);
  /** The cut he picked to compare with. Until then it is the one before. */
  const [against, setAgainst] = useState<{ cutId: string | undefined } | null>(null);
  const beforeId = against ? against.cutId : earlierCut(cuts, cut?.id);
  const versus = useVersus(projectFilm, view === "compare", beforeId, cut?.id);

  const batch = [...groups.draft, ...groups.accepted];
  const send = () => {
    // The note he is still writing goes too.
    const written = store.get("note", composer.leave());
    sendNotes(store, projectId, written ? [...batch, written] : batch);
  };
  const step = (direction: 1 | -1) => {
    if (versus) {
      versus.jump(direction);
      return;
    }
    const { done, failed, working, waiting, guest, finding, log } = groups;
    const all = view === "log" ? log : [...batch, ...working, ...waiting, ...done, ...failed, ...guest, ...finding];
    const at = all.findIndex(({ id }) => id === selected?.id);
    const next = at < 0 ? all.at(direction > 0 ? 0 : -1) : all[at + direction];
    if (next) open(next);
  };
  const toggleCompare = () => cuts.length > 0 && setView(view === "compare" ? "notes" : "compare");
  const { current: finding, accept, dismiss } = findings;

  useTypeToNote(player, composer.open);
  useCommands([
    { id: "note", title: "Leave a note here", group: GROUP, keys: "n", wins: true, run: () => composer.open() },
    { id: "send-notes", title: "Send notes", group: GROUP, keys: "mod+enter", run: send },
    { id: "note-back", title: versus ? "Previous change" : "Previous note", group: GROUP, keys: "[", run: () => step(-1) },
    { id: "note-on", title: versus ? "Next change" : "Next note", group: GROUP, keys: "]", run: () => step(1) },
    { id: "compare", title: "Compare two cuts", group: GROUP, keys: "v", run: toggleCompare },
    { id: "note-log", title: "Every note so far", group: GROUP, run: () => setView(view === "log" ? "notes" : "log") },
    { id: "screen", title: "Screen it for the room", group: GROUP, keys: "shift+f", wins: true, words: "full screen guests theater house lights", run: () => setScreening(true) },
    ...cuts.map(({ id, data }) => ({ id: `watch-${id}`, title: `Watch ${data.name}`, group: GROUP, run: () => watch(id) })),
    ...(finding
      ? [
          { id: "accept", title: "Accept this finding", group: GROUP, keys: "enter", run: () => accept(finding) },
          { id: "dismiss", title: "Dismiss this finding", group: GROUP, keys: ["backspace", "delete"], run: () => dismiss(finding) },
        ]
      : []),
  ]);
  useStageParts({ projectFilm, review, composer, versus, cuts, cutId: cut?.id, beforeId, isScreening, onScreening: setScreening });

  const roll = useCallback(() => {
    player.pause();
    setPremiere(true);
  }, [player]);
  const { dismissed, forget } = findings;
  const isHere = useSelect((each) => each.hasProject(projectId));
  useEffect(() => {
    if (isHere) explainUnfinished(store, projectId);
  }, [store, projectId, isHere]);
  const isQuiet = Object.entries(groups).every(([stage, notes]) => stage === "log" || notes.length === 0);
  return (
    <div className="review" data-view={view}>
      <header className="review-head">
        <CutBar cuts={cuts} cutId={cut?.id} onCut={watch} view={view} onView={setView} />
        <Composer composer={composer} player={player} />
        <Verdict player={player} />
      </header>
      <div className="review-body">
        {view === "log" && (
          <Log
            notes={groups.log}
            film={film}
            projectId={projectId}
            selectedId={selected?.id}
            onOpen={open}
            onAnswer={(note, text) => followUp(store, note, text) && setView("notes")}
          />
        )}
        {view === "compare" && <Changes cuts={cuts} versus={versus} beforeId={beforeId} onBefore={(id) => setAgainst({ cutId: id })} player={player} />}
        {view === "notes" && (
          <>
            <NoteList review={review} projectFilm={projectFilm} onTake={accept} onDismiss={dismiss} />
            {isQuiet && <Quiet hasLog={groups.log.length > 0} />}
            {cut && <Panel projectId={projectId} cut={cut} hasFindings={groups.finding.length > 0} />}
          </>
        )}
      </div>
      <footer className="review-foot" ref={inCorner}>
        {dismissed && <WhyNot key={dismissed.id} noteId={dismissed.id} onWhy={(why) => explainDismissal(store, dismissed.id, why)} onDone={forget} />}
        {batch.length > 0 && (
          <Button look="primary" keys="mod+enter" onClick={send}>
            Send {countNotes(batch.length)}
          </Button>
        )}
        {batch.length === 0 && cut && <Finish key={cut.id} cut={cut} isNext={isQuiet} onApproved={roll} onSoundNote={() => composer.open({ whole: true })} />}
      </footer>
      {isPremiere && <Premiere title={title ?? ""} onDone={() => setPremiere(false)} />}
    </div>
  );
}

function Quiet({ hasLog }: { hasLog: boolean }) {
  const line = hasLog ? "Every note is done. Stick a fork in it." : "Watch it. When something bugs you, stop and start typing.";
  return <EmptyState art={<EmptyReview size="100%" />} line={line} />;
}

/** The cuts there are to watch, newest first. One with nothing in it yet is left out. */
function useCuts(projectId: string) {
  const all = useSelect((store) => store.list("cut", projectId));
  return useMemo(
    () => all.filter(({ data }) => data.sections.length > 0 || data.renderAssetId).sort((a, b) => b.data.number - a.data.number),
    [all],
  );
}
