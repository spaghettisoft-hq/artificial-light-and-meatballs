import "./words/words.css";
import { useEffect, useMemo } from "react";
import { EmptyReview } from "../art";
import { type OnStage, type ProjectFilm, useOnStage } from "../player";
import { useCommands } from "../shell/commands";
import { NextRoom, RoomLink } from "../shell/NextRoom";
import { inCorner } from "../splicey/ground";
import { losesSound, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { BrandType } from "./cards/BrandType";
import { CardEditor } from "./cards/CardEditor";
import { setPause } from "./edit/moves";
import type { Edit } from "./edit/shots";
import type { Lens } from "./lens";
import { Opening } from "./Opening";
import { FixClip } from "./postfx/FixClip";
import { addFile } from "./shot/shot-commands";
import { RegenerateQuestion } from "./shot/Regenerate";
import { ShotPanel } from "./shot/ShotPanel";
import { Listening } from "./sound/Listening";
import { Hands } from "./strip/hands";
import { useDesk } from "./use-desk";
import { CaptionList } from "./words/CaptionList";
import { CaptionOnPicture } from "./words/CaptionOnPicture";

type CuttingProps = {
  projectId: string;
  projectFilm: ProjectFilm;
  lens: Exclude<Lens, "review">;
  isPhone: boolean;
  /** Something is written, so there is something to cut. */
  hasFilm: boolean;
  onMake: () => void;
  onLens: (lens: Lens) => void;
};

/** The three lenses that work on the cut. The strip is the instrument, and everything plays as it changes. */
export function Cutting({ projectId, projectFilm, lens, isPhone, hasFilm, onMake, onLens }: CuttingProps) {
  const store = useStore();
  const { desk, cut } = useDesk(projectFilm);
  const isSound = lens === "sound";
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
  const onStage = useMemo<OnStage>(
    () =>
      !cutId || isPhone
        ? { onGap: () => undefined, ...(cutId && { over: <Opening desk={desk} cutId={cutId} /> }) }
        : {
            over: (
              <>
                <Opening desk={desk} cutId={cutId} />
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
  useCommands(cut && !isPhone ? [{ id: "listen", title: isSound ? "Look at the picture" : "Listen to the mix", group: "Cutting", keys: "v", words: "sound mix score music", run: () => onLens(isSound ? "picture" : "sound") }] : []);

  if (!cut) {
    return (
      <EmptyState
        art={<EmptyReview size="100%" />}
        line={hasFilm ? "The storyboard plays from start to finish, and nobody has cut it yet." : "There is nothing to cut, because nothing is written yet."}
        action={hasFilm ? <Button look="primary" onClick={onMake}>Cut it</Button> : <RoomLink room="script" look="primary">Write it</RoomLink>}
      />
    );
  }
  return (
    <>
      <div className="cut-body">
        {lens === "sound" && <Listening desk={desk} cut={cut} projectId={projectId} isPhone={isPhone} />}
        {lens === "words" && <CaptionList desk={desk} projectFilm={projectFilm} />}
        {lens === "picture" && (
          <>
            <BrandType desk={desk} cut={cut} />
            <ShotPanel desk={desk} projectId={projectId} />
          </>
        )}
      </div>
      <RegenerateQuestion desk={desk} projectId={projectId} />
      <FixClip desk={desk} projectId={projectId} />
      {cut.data.status === "approved" && (
        <footer className="cut-foot" ref={inCorner}>
          <NextRoom look="primary" />
        </footer>
      )}
    </>
  );
}
