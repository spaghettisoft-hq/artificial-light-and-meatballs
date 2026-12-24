import "./cut.css";
import "./family/family.css";
import "./words/words.css";
import { useEffect, useMemo } from "react";
import { EmptyReview } from "../art";
import { type OnStage, useOnStage, useProjectFilm } from "../player";
import { useCommands } from "../shell/commands";
import { CUT_IT, RoomLink } from "../shell/NextRoom";
import { moveTo, useSpot } from "../shell/router";
import { losesSound, useSelect, useStore } from "../store";
import { Button, EmptyState, SegmentedControl, useMedia } from "../ui";
import { cutsOf, makeCut } from "./actions";
import { CardEditor } from "./cards/CardEditor";
import { CutName } from "./CutName";
import { setPause } from "./edit/moves";
import type { Edit } from "./edit/shots";
import { Opening } from "./Opening";
import { ExportBar } from "./export/ExportBar";
import { makeVersion } from "./family/child";
import { News, Shorter } from "./family/Family";
import { Framing } from "./family/Framing";
import { BrandType } from "./cards/BrandType";
import type { Variant } from "./family/names";
import { Versions, variantsFor } from "./family/Versions";
import { addFile } from "./shot/shot-commands";
import { ShotPanel } from "./shot/ShotPanel";
import { Listening } from "./sound/Listening";
import { Hands } from "./strip/hands";
import { useDesk } from "./use-desk";
import { CaptionList } from "./words/CaptionList";
import { CaptionOnPicture } from "./words/CaptionOnPicture";

type Lens = "picture" | "sound" | "words";

/** Where the film becomes the film. The strip is the instrument, and everything plays as it changes. */
export default function CutRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const projectFilm = useProjectFilm(projectId);
  const { desk, cut, cuts } = useDesk(projectFilm);
  // Cutting needs a wider strip than a thumb leaves, so on a phone he watches, switches scores and exports.
  const isPhone = useMedia("(max-width: 640px)");
  const view = useSpot((at) => at.view);
  const lens: Lens = isPhone || view === "sound" ? "sound" : view === "words" ? "words" : "picture";
  const isSound = lens === "sound";
  const setLens = (next: Lens) => moveTo({ view: next === "picture" ? undefined : next });
  const make = () => {
    const id = makeCut(store, projectFilm);
    if (!id) return;
    moveTo({ cut: id });
    projectFilm.player.playFrom(projectFilm.player.frame);
  };
  const show = (id: string) => moveTo({ cut: id });
  const makeIt = (variant: Variant) => {
    desk.flush();
    // What he did a moment ago is saved now, and an approved cut may have gone on as the next one.
    const id = desk.cut && makeVersion(store, desk.cut, variant, cutsOf(store, projectId));
    if (id) moveTo({ cut: id, view: undefined });
  };
  const hands = useMemo(
    () =>
      new Hands(desk, ({ files, carried }, place) => {
        if (carried?.kind === "asset") for (const id of carried.ids) addFile(desk, store, id, place);
        const project = store.get("project", projectId)?.data;
        for (const file of files) {
          void store.uploads.add([file], { projectId, silentOnly: losesSound(file, project), goal: { to: "library" }, onStored: (id) => addFile(desk, store, id, place) });
        }
      }),
    [desk, store, projectId],
  );
  useEffect(() => hands.listen(isSound), [hands, isSound]);

  const cutId = cut?.id;
  const hasCut = cutId !== undefined;
  const onStage = useMemo<OnStage>(
    () =>
      !cutId || isPhone
        ? { onGap: () => undefined, ...(cutId && { over: <Opening desk={desk} cutId={cutId} /> }) }
        : {
            over: (
              <>
                <Opening desk={desk} cutId={cutId} />
                <Framing desk={desk} />
                <CardEditor desk={desk} />
                {lens === "words" && <CaptionOnPicture desk={desk} />}
              </>
            ),
            tool: hands,
            onGap: ({ beatId, gapFrames, done }) => {
              const make = (edit: Edit) => setPause(edit, beatId, gapFrames);
              if (done) desk.commit("Change a pause", make);
              else desk.preview(make);
            },
          },
    [desk, hands, cutId, isPhone, lens],
  );
  useOnStage(projectFilm, onStage);
  useCommands([
    { id: "make-cut", title: "Make a cut from the storyboard", group: "Cutting", words: "freeze new version", run: make },
    ...(cut && !isPhone ? variantsFor(cut, cuts).map(({ id, title, variant }) => ({ id, title, group: "Cutting", words: "version length shape vertical square cutdown short", run: () => makeIt(variant) })) : []),
    ...(hasCut && !isPhone
      ? [{ id: "listen", title: isSound ? "Look at the picture" : "Listen to the mix", group: "Cutting", keys: "v", words: "sound mix score music", run: () => setLens(isSound ? "picture" : "sound") }]
      : []),
  ]);
  const hasFilm = useSelect((each) => each.list("scene", projectId).length > 0);
  // "Cut it" was the press that asks for a cut. Whoever comes here by the room's name only looks.
  const isAsked = useSpot((at) => at.open === CUT_IT);
  useEffect(() => {
    if (!isAsked) return;
    moveTo({ open: undefined });
    if (hasFilm && cutsOf(store, projectId).length === 0) make();
  }, [isAsked, hasFilm]);

  if (!cut) {
    return (
      <div className="cut">
        <EmptyState
          art={<EmptyReview size="100%" />}
          line={hasFilm ? "The storyboard plays from start to finish, and nobody has cut it yet." : "There is nothing to cut, because nothing is written yet."}
          action={hasFilm ? <Button look="primary" onClick={make}>Cut it</Button> : <RoomLink room="write" look="primary">Write it</RoomLink>}
        />
      </div>
    );
  }
  return (
    <div className="cut">
      <header className="cut-head">
        <CutName cuts={cuts} cut={cut} onCut={show} onMake={hasFilm ? make : undefined} />
        {!isPhone && (
          <SegmentedControl<Lens>
            label="Look, listen or read"
            value={lens}
            options={[
              { value: "picture", label: "Picture" },
              { value: "sound", label: "Sound" },
              { value: "words", label: "Captions" },
            ]}
            onChange={setLens}
          />
        )}
      </header>
      <div className="cut-body">
        <Versions cut={cut} cuts={cuts} onCut={show} onMake={isPhone ? undefined : makeIt} />
        {!isPhone && <News cut={cut} cuts={cuts} onCut={show} />}
        {lens === "sound" && <Listening desk={desk} cut={cut} projectId={projectId} isPhone={isPhone} />}
        {lens === "words" && <CaptionList desk={desk} projectFilm={projectFilm} />}
        {lens === "picture" && (
          <>
            <BrandType desk={desk} cut={cut} />
            <ShotPanel desk={desk} projectId={projectId} />
            <Shorter desk={desk} cut={cut} cuts={cuts} />
          </>
        )}
      </div>
      <ExportBar key={cut.id} desk={desk} cut={cut} cuts={cuts} />
    </div>
  );
}
