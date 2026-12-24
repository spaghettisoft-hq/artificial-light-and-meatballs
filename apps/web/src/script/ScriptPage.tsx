import { useRef } from "react";
import { useCommands } from "../shell/commands";
import { useSceneIds, useSelect } from "../store";
import { Skeleton } from "../ui";
import { BlankPage } from "./BlankPage";
import { useArrival, useEditHere } from "./hooks";
import { SceneBlock } from "./SceneBlock";
import { useScript } from "./ui-state";

/** The whole script on one page. `dialogue` leaves only who says what. */
export function ScriptPage({ dialogue = false }: { dialogue?: boolean }) {
  const { projectId } = useScript();
  const ids = useSceneIds(projectId);
  const isHere = useSelect((store) => store.hasProject(projectId));
  const page = useRef<HTMLDivElement>(null);
  const editHere = useEditHere(page);
  useArrival(page);
  useCommands([{ id: "edit-line", title: "Edit this line", group: "Script", keys: "enter", keyOnly: true, run: editHere }]);
  return (
    <div className="page-of-script" data-script="page" data-dialogue={dialogue ? "" : undefined} ref={page}>
      {ids.length > 0 ? ids.map((id, index) => <SceneBlock key={id} id={id} number={index + 1} />) : isHere ? <BlankPage /> : <Loading />}
    </div>
  );
}

function Loading() {
  return [1, 2, 3].map((row) => <Skeleton key={row} height="96px" />);
}
