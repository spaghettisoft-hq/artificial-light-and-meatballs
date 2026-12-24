import "./rehearse.css";
import { useEffect, useRef, useState } from "react";
import { useProjectFilm } from "../player";
import { useFullscreen } from "../player/use-fullscreen";
import { useQuiet } from "../player/use-quiet";
import { TooltipHost } from "../ui";
import { useEntity, useSelect } from "../store";
import { GROUP, talkCommands, useTalkKeys } from "./keys";
import { Now } from "./Pictures";
import type { Talk } from "./talk";
import { useAwake, useTalk, useTalkState } from "./use-talk";

/** The window on the big screen. The slide and nothing else. */
export function Audience({ projectId }: { projectId: string }) {
  const project = useEntity("project", projectId);
  const isHere = useSelect((store) => store.hasProject(projectId));
  useEffect(() => {
    document.title = project ? `${project.data.title} · Audience` : "Audience";
  }, [project]);
  return <div className="audience">{project && isHere ? <Show projectId={projectId} /> : null}</div>;
}

function Show({ projectId }: { projectId: string }) {
  const { player } = useProjectFilm(projectId);
  const talk = useTalk(player, projectId, "audience");
  return talk && <Screen talk={talk} />;
}

function Screen({ talk }: { talk: Talk }) {
  const root = useRef<HTMLDivElement>(null);
  const { black } = useTalkState(talk);
  const [full, toggleFull] = useFullscreen(root);
  const quiet = useQuiet(root, true);
  const [isUsed, setUsed] = useState(false);
  useAwake(true);
  useTalkKeys([
    ...talkCommands(talk),
    { id: "talk-full", title: "Full screen", group: GROUP, keys: "f", run: (event) => !event?.repeat && toggleFull() },
  ]);
  useEffect(() => {
    const touched = () => setUsed(true);
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, touched);
    // Browsers keep sound off until somebody touches the window. It moves here once it can be heard.
    const timer = window.setInterval(() => talk.checkSound(), 250);
    return () => {
      for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, touched);
      window.clearInterval(timer);
    };
  }, [talk]);
  return (
    <div className="audience-screen" ref={root} data-quiet={quiet ? "" : undefined} onDoubleClick={toggleFull}>
      <Now player={talk.player} black={black} />
      {!full && !isUsed && <p>Drag this window to the big screen, click it, and press F.</p>}
      <TooltipHost />
    </div>
  );
}
