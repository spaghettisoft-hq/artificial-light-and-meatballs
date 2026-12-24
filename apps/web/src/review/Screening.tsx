import "./screening.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { Face, type Mood } from "../art";
import { noteFrame, type NoteTarget, targetAt } from "../film";
import { fly, visualRect } from "../motion";
import { type ProjectFilm, useDeck, usePlayerState } from "../player";
import { useCommands, useOnlyKeysOf } from "../shell/commands";
import { useCover } from "../shell/cover";
import { keep, keepUntilSaved, kept } from "../shell/kept";
import { useStore } from "../store";
import { Button, InlineText } from "../ui";
import { BareButton } from "../ui/Button";
import { leaveNote } from "./actions";

const GROUP = "Screening";
const REACTIONS: { mood: Mood; words: string }[] = [
  { mood: "laughing", words: "Ha!" },
  { mood: "loving", words: "Love it" },
  { mood: "startled", words: "Whoa" },
  { mood: "lost", words: "Lost me" },
  { mood: "bored", words: "Too long" },
];

/** By the film on screen, a cut or the live one. What was begun over one says nothing about another. */
const nameOf = (filmId: string): string => `screening.${filmId}`;
const count = z.optional(z.number());
const id = z.optional(z.string());
const unsaid = z.object({
  text: z.string(),
  name: z.string(),
  /** What the words are about, as a note has it. So they keep their moment when a scene before it gets longer. */
  target: z.optional(z.object({ cutId: id, start: count, end: count, sceneId: id, beatId: id, shotId: id })),
  /** All there was in the first version. */
  frame: count,
});

function readUnsaid(filmId: string): z.infer<typeof unsaid> | null {
  try {
    return unsaid.safeParse(JSON.parse(kept(nameOf(filmId)) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

type ScreeningProps = { projectFilm: ProjectFilm; onLeave: () => void };

/**
 * The film and nothing else, for people on a sofa. A tap or Space stops it and asks what they think.
 * One face is an answer, and the film goes on.
 */
export function Screening({ projectFilm, onLeave }: ScreeningProps) {
  const { player, projectId } = projectFilm;
  const store = useStore();
  const { film, status } = usePlayerState(player);
  const root = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  /** What somebody began to say when the page closed or the lights went up. */
  const [filmId] = useState(film?.id ?? projectId);
  const [unsaid] = useState(() => readUnsaid(filmId));
  const [asking, setAsking] = useState(unsaid !== null);
  const [text, setText] = useState(unsaid?.text ?? "");
  /** The device goes around, so the last name stays until somebody changes it. */
  const [name, setName] = useState(unsaid?.name ?? "");
  const placeAt = useCallback(
    (frame: number): NoteTarget | undefined => {
      const shown = player.getState().film;
      return shown && targetAt(shown, { frame, scope: "frame" }, { liveId: projectId, isScene: (id) => store.get("scene", id) !== undefined });
    },
    [player, projectId, store],
  );
  /** Where the words were begun. They are about that moment, also when the film went on or changed in between. */
  const about = useRef<NoteTarget | undefined>(unsaid?.target);
  const write = (next: { text?: string; name?: string }) => {
    const now = { text, name, ...next };
    setText(now.text);
    setName(now.name);
    about.current = now.text.trim() ? (about.current ?? placeAt(player.frame)) : undefined;
    keep(nameOf(filmId), !now.text.trim() ? null : JSON.stringify({ ...now, target: about.current }));
  };
  const [left, setLeft] = useState<Mood | "words" | null>(null);
  useDeck(player, host);
  useScreen(root, onLeave);

  const carryOn = useCallback(() => {
    field.current?.blur();
    // After the last frame there is nothing to go on to. What is left is to watch it again or leave.
    if (player.getState().status === "ended") return;
    setAsking(false);
    player.play();
  }, [player]);
  const ask = () => {
    player.pause();
    setLeft(null);
    setAsking(true);
  };
  const say = (words: string | null, mood: Mood | "words") => {
    const shown = player.getState().film;
    const own = text.trim();
    if (!shown || (!words && !own)) {
      carryOn();
      return;
    }
    const leave = (body: string, target: NoteTarget) => leaveNote(store, projectId, { body, target, source: "guest", guest: name.trim() || undefined });
    const now = placeAt(player.frame) ?? {};
    const then = about.current ?? now;
    // A face is about what is on screen. Words from an earlier stop are not, so they are a reaction of their own.
    if (words && own && noteFrame(shown, then, projectId) !== player.frame) {
      leave(own, then);
      leave(words, now);
    } else leave([words, own].filter(Boolean).join(". ").replace("!. ", "! "), own ? then : now);
    // A field with the caret keeps its words, and these are said.
    field.current?.blur();
    setText("");
    about.current = undefined;
    keepUntilSaved(store, nameOf(filmId));
    setLeft(mood);
    carryOn();
  };
  const press = () => (asking || player.getState().status !== "playing" ? carryOn() : ask());
  // He asked for the film by coming here. If somebody was in the middle of a sentence, it goes on from there.
  const isThere = film !== undefined;
  useEffect(() => {
    if (!isThere) return;
    if (unsaid) {
      // It can be playing in the room behind this.
      player.pause();
      about.current ??= unsaid.frame === undefined ? undefined : placeAt(unsaid.frame);
      const shown = player.getState().film;
      const frame = shown && about.current && noteFrame(shown, about.current, projectId);
      // Their scene can be gone. The words are still theirs to say.
      if (frame !== undefined) player.seek(frame);
    } else player.play();
  }, [player, projectId, isThere, unsaid, placeAt]);

  // The film is over. That is when people talk. It can have ended in the room before, and then it plays again by now.
  const isOver = status === "ended";
  useEffect(() => {
    if (isOver && player.getState().status === "ended") setAsking(true);
  }, [player, isOver]);
  useEffect(() => {
    if (!left) return undefined;
    const timer = setTimeout(() => setLeft(null), 1400);
    return () => clearTimeout(timer);
  }, [left]);

  // Whoever holds the device can say something, and touch nothing of the director's.
  useOnlyKeysOf(GROUP);
  useCommands([
    { id: "screening-stop", title: "Stop and say something", group: GROUP, keys: "space", wins: true, run: press },
    { id: "screening-leave", title: "Lights up", group: GROUP, keys: ["escape", "shift+f", "f"], wins: true, run: onLeave },
    ...REACTIONS.map(({ mood, words }, index) => ({
      id: `reaction-${mood}`,
      title: words,
      group: GROUP,
      keys: String(index + 1),
      wins: true,
      run: () => (asking ? say(words, mood) : undefined),
    })),
  ]);

  const ratio = film ? film.width / film.height : 16 / 9;
  return (
    <div className="screening" ref={root} data-asking={asking ? "" : undefined} aria-label="Screening" role="region">
      <div className="screening-room" onClick={press}>
        <div ref={host} className="screening-picture" style={{ "--ratio": ratio }} />
      </div>
      {left && (
        <p className="screening-left" role="status">
          {left !== "words" && <Face mood={left} size={56} />}
          Got it
        </p>
      )}
      {asking && (
        <div className="screening-ask">
          <h2 className="sr-only">What did you think?</h2>
          <div className="screening-faces">
            {REACTIONS.map(({ mood, words }) => (
              <BareButton key={mood} type="button" onClick={() => say(words, mood)}>
                <Face mood={mood} size="100%" />
                {words}
              </BareButton>
            ))}
          </div>
          <div className="screening-words" data-own-undo="">
            <InlineText ref={field} label="In your own words" placeholder="Or say it" value={text} onChange={(words) => write({ text: words })} onSubmit={() => say(null, "words")} />
            <InlineText label="Your first name" placeholder="Name" value={name} onChange={(own) => write({ name: own })} onSubmit={() => (text.trim() ? say(null, "words") : undefined)} />
            {text.trim() ? <Button onClick={() => say(null, "words")}>Leave it</Button> : null}
          </div>
          <div className="screening-end">
            {isOver ? (
              <Button look="quiet" onClick={() => { setAsking(false); player.seek(0); player.play(); }}>
                Watch again
              </Button>
            ) : (
              <Button look="quiet" onClick={carryOn}>
                Carry on
              </Button>
            )}
            <Button look="quiet" onClick={onLeave}>
              Lights up
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Takes the whole screen where the browser allows it. The picture grows out of the stage. */
function useScreen(root: React.RefObject<HTMLElement | null>, onLeave: () => void): void {
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  }, [onLeave]);
  useLayoutEffect(() => {
    const element = root.current;
    const stage = element?.closest(".stage");
    const picture = element?.querySelector<HTMLElement>(".screening-picture");
    if (stage && picture) fly(picture, visualRect(stage), { spring: "settle", scale: true, picture: picture.offsetWidth / Math.max(1, picture.offsetHeight) });
  }, [root]);
  // A guest can't reach what is behind it.
  useCover(root);
  useEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    let isFull = false;
    // On a touch screen the window is already the whole screen, and there Safari warns about typing in full screen.
    if (!matchMedia("(pointer: coarse)").matches) void element.requestFullscreen?.({ navigationUI: "hide" }).catch(() => undefined);
    const changed = () => {
      if (document.fullscreenElement === element) isFull = true;
      else if (isFull) leave.current();
    };
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [root]);
}
