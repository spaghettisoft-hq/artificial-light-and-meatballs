import "../cut/cut.css";
import "../cut/family/family.css";
import "./publish.css";
import { useMemo } from "react";
import { EmptyReview } from "../art";
import { cutsOf } from "../cut/actions";
import { CutName } from "../cut/CutName";
import { ExportBar } from "../cut/export/ExportBar";
import { makeVersion } from "../cut/family/child";
import { News, Shorter } from "../cut/family/Family";
import { Framing, FramingHint } from "../cut/family/Framing";
import type { Variant } from "../cut/family/names";
import { Versions, variantsFor } from "../cut/family/Versions";
import { Opening } from "../cut/Opening";
import { useDesk } from "../cut/use-desk";
import { useMakeCut } from "../cut/use-make-cut";
import { type OnStage, useOnStage, useProjectFilm } from "../player";
import { useCommands } from "../shell/commands";
import { CUT_IT, RoomLink } from "../shell/NextRoom";
import { moveTo } from "../shell/router";
import { useSelect, useStore } from "../store";
import { EmptyState, useMedia } from "../ui";

const show = (id: string) => moveTo({ cut: id });

/** Where the film goes out: every shape and length it needs, what stays in the frame of each, and the files. */
export default function PublishRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const projectFilm = useProjectFilm(projectId);
  const { desk, cut, cuts } = useDesk(projectFilm);
  // Framing needs more of the picture than a thumb leaves, so on a phone he picks a version and gets its files.
  const isPhone = useMedia("(max-width: 640px)");
  const hasFilm = useSelect((each) => each.list("scene", projectId).length > 0);
  const make = useMakeCut(projectFilm);
  const makeIt = (variant: Variant) => {
    desk.flush();
    // What he did a moment ago is saved now, and an approved cut may have gone on as the next one.
    const id = desk.cut && makeVersion(store, desk.cut, variant, cutsOf(store, projectId));
    if (id) show(id);
  };
  const cutId = cut?.id;
  const onStage = useMemo<OnStage>(
    () => ({
      ...(cutId && {
        over: (
          <>
            <Opening desk={desk} cutId={cutId} />
            {!isPhone && <Framing desk={desk} />}
          </>
        ),
      }),
      // The timing is Edit's.
      onGap: () => undefined,
    }),
    [desk, cutId, isPhone],
  );
  useOnStage(projectFilm, onStage);
  useCommands([
    { id: "make-cut", title: "Make a cut from the storyboard", group: "Cutting", words: "freeze new version", run: make },
    ...(cut && !isPhone ? variantsFor(cut, cuts).map(({ id, title, variant }) => ({ id, title, group: "Publishing", words: "version length shape vertical square cutdown short", run: () => makeIt(variant) })) : []),
  ]);
  if (!cut) {
    return (
      <div className="cut publish">
        <EmptyState
          art={<EmptyReview size="100%" />}
          line={hasFilm ? "Nobody has cut it yet. What goes out is a cut." : "There is nothing to send out, because nothing is written yet."}
          action={hasFilm ? <RoomLink room="edit" open={CUT_IT} look="primary">Cut it</RoomLink> : <RoomLink room="script" look="primary">Write it</RoomLink>}
        />
      </div>
    );
  }
  return (
    <div className="cut publish">
      <header className="cut-head">
        <CutName cuts={cuts} cut={cut} onCut={show} onMake={hasFilm ? make : undefined} />
      </header>
      <div className="cut-body">
        <Versions cut={cut} cuts={cuts} onCut={show} onMake={isPhone ? undefined : makeIt} />
        {!isPhone && (
          <>
            <News cut={cut} cuts={cuts} onCut={show} />
            <FramingHint desk={desk} />
            <Shorter desk={desk} cut={cut} cuts={cuts} />
          </>
        )}
      </div>
      <ExportBar key={cut.id} desk={desk} cut={cut} cuts={cuts} />
    </div>
  );
}
