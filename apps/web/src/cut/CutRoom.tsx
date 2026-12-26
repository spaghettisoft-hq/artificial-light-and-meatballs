import "./cut.css";
import { useEffect } from "react";
import { useProjectFilm } from "../player";
import { ReviewBar } from "../review/CutBar";
import { ReviewLens } from "../review/ReviewLens";
import { useCommands } from "../shell/commands";
import { CUT_IT } from "../shell/NextRoom";
import { moveTo, useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { SegmentedControl, useMedia } from "../ui";
import { cutsOf } from "./actions";
import { CutName } from "./CutName";
import { Cutting } from "./Cutting";
import { type Lens, lensesOn, lensIn } from "./lens";
import { useCut } from "./use-desk";
import { useMakeCut } from "./use-make-cut";

/**
 * Where the film becomes the film. Every lens is about the same cut and the same frame. Three of them work on it, and
 * the fourth judges it.
 */
export default function CutRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const projectFilm = useProjectFilm(projectId);
  const isPhone = useMedia("(max-width: 640px)");
  const lens = useSpot((at) => lensIn(at.view, isPhone));
  const { cut, cuts } = useCut(projectId);
  const make = useMakeCut(projectFilm);
  const hasFilm = useSelect((each) => each.list("scene", projectId).length > 0);
  const isHere = useSelect((each) => each.hasProject(projectId));
  const isReview = lens === "review";
  const setLens = (next: Lens) => moveTo({ view: next === "picture" ? undefined : next });
  useCommands([
    { id: "make-cut", title: "Make a cut from the storyboard", group: "Cutting", words: "freeze new version", run: make },
    ...(isReview ? [] : [{ id: "review", title: "Review it", group: "Review", words: "notes critics panel watch approve compare", run: () => setLens("review") }]),
  ]);
  // "Cut it" was the press that asks for a cut. Whoever comes here by the room's name only looks.
  const isAsked = useSpot((at) => at.open === CUT_IT);
  useEffect(() => {
    // Until the film is here, nobody knows whether it has a cut.
    if (!isAsked || !isHere) return;
    moveTo({ open: undefined });
    if (hasFilm && cutsOf(store, projectId).length === 0) make();
  }, [isAsked, isHere, hasFilm, store, projectId, make]);
  return (
    <div className="cut" data-lens={lens}>
      {/* It stays the same from lens to lens, so the caret and the marker do too. */}
      {(cut || hasFilm || isReview) && (
        <header className="cut-head">
          {isReview ? <ReviewBar projectId={projectId} /> : cut && <CutName cuts={cuts} cut={cut} onCut={(id) => moveTo({ cut: id })} onMake={hasFilm ? make : undefined} />}
          <SegmentedControl<Lens> label="Look, listen, read or review" value={lens} options={lensesOn(isPhone)} onChange={setLens} />
        </header>
      )}
      {isReview ? <ReviewLens projectId={projectId} /> : <Cutting projectId={projectId} projectFilm={projectFilm} lens={lens} isPhone={isPhone} hasFilm={hasFilm} onMake={make} onLens={setLens} />}
    </div>
  );
}
