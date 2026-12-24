import "./rehearse.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyReview } from "../art";
import { useOnStage, useProjectFilm } from "../player";
import { useFullscreen } from "../player/use-fullscreen";
import { useQuiet } from "../player/use-quiet";
import { useOnlyKeysOf } from "../shell/commands";
import { inCorner } from "../splicey/ground";
import { useEntity } from "../store";
import { Button, EmptyState, IconButton, MenuButton } from "../ui";
import { ArrowLeft, ArrowRight, Ellipsis, Maximize, Minimize, Presentation } from "../ui/icons";
import { ExportTalk } from "./ExportTalk";
import { GROUP, talkCommands, useTalkKeys } from "./keys";
import { Pictures } from "./Pictures";
import { Prompter } from "./Prompter";
import type { Scroller } from "./scroller";
import { nudge, setSettings, settings as currentSettings, useSettings } from "./settings";
import type { Talk } from "./talk";
import { TalkClockFace } from "./TalkClockFace";
import { useAwake, useTalk, useTalkFact } from "./use-talk";

/** The stage and its keys step aside. This room has the picture, and Space means "next". */
const NO_STAGE = { instead: <></> };

/** Say it out loud. The same view fills the screen on the day. */
export default function RehearseRoom({ projectId }: { projectId: string }) {
  const projectFilm = useProjectFilm(projectId);
  useOnStage(projectFilm, NO_STAGE);
  const talk = useTalk(projectFilm.player, projectId, "presenter");
  return talk && <Rehearsal talk={talk} projectId={projectId} />;
}

/** A click changes the words, the pictures and the clock, each by itself. This draws only when the talk does. */
const Rehearsal = memo(function Rehearsal({ talk, projectId }: { talk: Talk; projectId: string }) {
  const settings = useSettings();
  const clicks = useTalkFact(talk, "clicks");
  const hasAudience = useTalkFact(talk, "hasAudience");
  const target = useEntity("project", projectId)?.data.targetFrames;
  const root = useRef<HTMLElement>(null);
  /** A word about what a key just did. The usual line at the bottom is behind the full screen. */
  const [said, setSaid] = useState({ text: "", count: 0 });
  const say = (text: string) => setSaid(({ count }) => ({ text, count: count + 1 }));
  const scroller = useRef<Scroller>(null);
  const [full, toggleFull] = useFullscreen(root);
  const quiet = useQuiet(root, full);
  useAwake(full);
  useEffect(() => {
    // Filling the screen is how a talk begins, so a clip on the first slide begins with it.
    if (full && !talk.clock.hasStarted) talk.go(talk.getState().index);
  }, [full, talk]);
  // No key may open a sheet in front of an audience, or change the script.
  useOnlyKeysOf(GROUP, full);

  // `clicks` changes with the film, and the pace with it.
  const pace = useMemo(() => talk.pace(settings.wordsPerMinute, target), [talk, clicks, settings.wordsPerMinute, target]);
  const seconds = useCallback((index: number) => (pace.starts[index + 1] ?? pace.seconds) - (pace.starts[index] ?? 0), [pace]);

  const openAudience = () => {
    const opened = window.open(`/show/${encodeURIComponent(projectId)}`, `alm-audience-${projectId}`, "popup,width=1280,height=720");
    if (opened) opened.focus();
    else say("The browser stopped the second window. Allow pop-ups for ALM, then press W again.");
  };
  const speed = (by: number) => {
    nudge("wordsPerMinute", by);
    say(`${currentSettings().wordsPerMinute} words a minute`);
  };
  const line = (by: number) => scroller.current?.push(by * scroller.current.lineHeight);
  const flip = (what: "mirror" | "pictures" | "rolls") => setSettings({ [what]: !settings[what] });
  const group = GROUP;
  const more = [
    { id: "talk-rolls", title: settings.rolls ? "Stop the words from rolling" : "Roll the words at my speed", keys: "a", words: "teleprompter scroll auto", run: () => flip("rolls") },
    { id: "talk-slower", title: "Slower", keys: "[", words: "speed words per minute", run: () => speed(-5) },
    { id: "talk-faster", title: "Faster", keys: "]", words: "speed words per minute", run: () => speed(5) },
    { id: "talk-bigger", title: "Bigger words", keys: ["=", "+"], words: "text size", run: () => nudge("size", 4) },
    { id: "talk-smaller", title: "Smaller words", keys: ["-", "_"], words: "text size", run: () => nudge("size", -4) },
    { id: "talk-mirror", title: "Mirror for a teleprompter", keys: "m", words: "glass flip", run: () => flip("mirror") },
    { id: "talk-pictures", title: settings.pictures ? "Hide the slides" : "Show the slides", keys: "v", run: () => flip("pictures") },
    { id: "talk-reset", title: "Set the clock to zero", keys: "0", run: () => talk.resetClock() },
  ].map((each) => ({ ...each, group }));
  useTalkKeys([
    ...talkCommands(talk),
    { id: "talk-full", title: "Full screen", group, keys: "f", run: (event) => !event?.repeat && toggleFull() },
    { id: "talk-clock", title: "Start or stop the clock", group, keys: "t", run: (event) => !event?.repeat && talk.toggleClock() },
    { id: "talk-line-up", title: "Words back a line", group, keys: "arrowup", keyOnly: true, run: () => line(-1) },
    { id: "talk-line-down", title: "Words on a line", group, keys: "arrowdown", keyOnly: true, run: () => line(1) },
    { id: "talk-audience", title: "Open the audience's window", group, keys: "w", words: "second screen projector", run: openAudience },
    ...more,
  ]);

  if (clicks.length === 0) return <EmptyState art={<EmptyReview size="100%" />} line="Nothing to say yet. Write a line, and it is your first slide." />;
  return (
    <section
      className="rehearsal"
      ref={root}
      data-full={full ? "" : undefined}
      data-quiet={quiet ? "" : undefined}
      data-mirror={settings.mirror ? "" : undefined}
      data-pictures={settings.pictures ? "" : undefined}
      aria-label="Rehearsal"
    >
      {/* In the room, a press on a line goes there. On the day, a press anywhere is a click. */}
      <Prompter talk={talk} clicks={clicks} settings={settings} seconds={seconds} scroller={scroller} onPick={(index) => (full ? talk.next() : talk.go(index))} />
      <aside>
        {settings.pictures && <Pictures talk={talk} />}
        <TalkClockFace talk={talk} pace={pace} />
      </aside>
      {said.text && (
        <p className="talk-said" role="status" key={said.count} onAnimationEnd={() => setSaid({ text: "", count: said.count })}>
          {said.text}
        </p>
      )}
      <footer ref={inCorner}>
        <IconButton label="Slide before" keys="arrowleft" icon={<ArrowLeft />} onClick={() => talk.back()} />
        <IconButton label="Next slide" keys="space" icon={<ArrowRight />} className="talk-next-button" onClick={() => talk.next()} />
        <span className="talk-tools">
          {!full && (
            <span className="talk-wide">
              <ExportTalk projectId={projectId} />
            </span>
          )}
          <MenuButton
            label="How you read"
            icon={<Ellipsis />}
            align="end"
            items={more.map(({ id, title, keys, run }) => ({ id, label: title, keys: typeof keys === "string" ? keys : (keys[0] ?? ""), onSelect: run }))}
          />
          <IconButton label={hasAudience ? "The audience's window is open" : "A window for the audience"} keys="w" className="talk-wide" pressed={hasAudience} icon={<Presentation />} onClick={openAudience} />
          {full ? (
            <IconButton label="Leave full screen" keys="f" icon={<Minimize />} onClick={toggleFull} />
          ) : (
            <Button look="primary" icon={<Maximize />} keys="f" onClick={toggleFull}>
              Full screen
            </Button>
          )}
        </span>
      </footer>
    </section>
  );
});
