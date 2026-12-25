import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dragPicture, spareOf } from "../artboard/drag-picture";
import { FileButtons } from "../artboard/FileButtons";
import { LiveCard } from "../artboard/LiveCard";
import { useTyped } from "../artboard/use-typed";
import type { Film } from "../film";
import { clipFrames } from "../film/timing";
import { useShared } from "../motion";
import { type FilmPlayer, useFrame, usePlayerKeys } from "../player";
import { useCommands } from "../shell/commands";
import { type Store, useSelect, useStore } from "../store";
import { Button, IconButton, MenuButton, SegmentedControl } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowLeft, LayoutTemplate, Volume2, VolumeX } from "../ui/icons";
import { canCrop, canMoveWords, HINTS, isStill, type Layout, LAYOUTS, type Meme, needsClip, needsPicture, type Picture, ratioOf, relayout, type Shape, SHAPES, typeInto, withLines, wordsOf, writeMeme } from "./meme";
import { Playing, useMemeFilm } from "./Pictures";
import { type Cut, memeIn, rootOf, saveMeme } from "./rounds";
import { Small } from "./Table";
import { Trim } from "./Trim";
import { useMoments } from "./use-moments";
import { keepWords, readWords } from "./words-draft";

type BigProps = {
  cut: Cut;
  saved: Meme;
  round: readonly Cut[];
  player: FilmPlayer;
  onPick: (cut: Cut) => void;
  /** An edit made a new version, and that is the one he is looking at now. */
  onVersion: (cutId: string) => void;
  onBack: () => void;
  /** Whether his caret is in a line. */
  onWriting: (isWriting: boolean) => void;
};

const SHAPE_NAMES: Record<Shape, string> = { original: "Original", "1:1": "1:1", "9:16": "9:16", "16:9": "16:9" };
const LAYOUT_NAMES: Record<Layout, string> = {
  bar: "Words above the picture", over: "Big words on the picture", line: "A subtitle", open: "Words first, then the clip",
  poster: "A poster", note: "A quiet note", sign: "A printed notice",
};

/** The one he picked, large. He types on it, pulls it about, trims it, and takes it away. */
export function Big({ cut, saved, round, player, onPick, onVersion, onBack, onWriting }: BigProps) {
  const store = useStore();
  /** What his hand is doing right now, to the meme as it is by then. It is on screen and not saved. */
  const [held, setHeld] = useState<{ make: Making } | null>(null);
  /** The cut that has his last step. A new version is known here before the page shows it. */
  const current = useRef(cut.id);
  useEffect(() => {
    current.current = cut.id;
  }, [cut.id]);
  const change = (label: string, make: Making) => {
    const id = saveMeme(store, current.current, label, make, saved);
    if (id === current.current) return;
    current.current = id;
    onVersion(id);
  };
  /** The meme that the line he is in was drawn from. Its layout stays when somebody changes that under him. */
  const began = useRef<Meme>(undefined);
  /** What he typed is a change too, and no reason to draw the line he is in again. */
  const saves = useRef(0);
  const rescue = useRescue(cut.projectId, saved.picture?.assetId);
  const [met, setMet] = useMet(useState(() => rootOf(store, cut))[0]);
  const [answers, setAnswers] = useState(0);
  const { draft, type, finish } = useTyped(cut.id, (typed) => {
    const now = store.get("cut", current.current);
    // It comes back with his words when he undoes the delete.
    if (!now) return false;
    // Somebody made something else of it while he was writing. With his words it is this meme again.
    const latest = memeIn(store, now) ?? (isUsable(store, saved) ? saved : undefined);
    const isRescued = rescue.keep(typed);
    if (!latest) return isRescued;
    const { theirs } = typeInto(latest, typed, began.current);
    const before = store.replacements(now.id, "signs");
    change("Change the words", (meme) => typeInto(meme, typed, began.current).meme);
    saves.current += store.replacements(now.id, "signs") - before;
    if (began.current) began.current = withLines(began.current, typed);
    if (Object.keys(theirs).length > 0) setMet({ ...met, ...theirs });
    return true;
  }, (slot, cutId = current.current) => {
    const now = store.get("cut", cutId);
    return now && memeIn(store, now)?.words[slot];
  });
  // He may leave the page with his caret still in a line. This comes after `useTyped` has saved the last of it.
  const { leave: rescueRest } = rescue;
  useEffect(() => rescueRest, [rescueRest]);
  const base = held ? held.make(saved) : saved;
  const meme: Meme = draft ? typeInto(base, draft, began.current).meme : base;
  // Undo, and taking somebody else's words, may change the line he is in. Nothing else may.
  const asked = `${useSelect((each) => each.replacements(cut.id, "signs")) - saves.current}/${answers}`;
  const drawnFor = useRef(asked);
  useEffect(() => {
    // His line is drawn again when he asks for it, and the others are up to date for as long as the layout is the same.
    if (began.current && (asked !== drawnFor.current || began.current.layout === saved.layout)) began.current = saved;
    drawnFor.current = asked;
  }, [saved, asked]);
  const caret = usePins(cut.id, saved.picture?.assetId);
  const whole = useMemeFilm(cut, meme);
  // The player draws the picture. The words lie on top, where he can type.
  const film = useMemo(() => ({ ...whole, overlays: [] }), [whole]);
  const { picture, layout } = meme;
  const { fps } = cut.data.format;
  const asset = useSelect((each) => each.get("asset", picture?.assetId));
  const moments = useMoments(picture?.media === "video" ? asset : undefined, fps);
  const total = (asset && clipFrames(asset.data, fps)) ?? 0;
  const ratio = ratioOf(meme);
  const share = useShared(`meme:${cut.id}`, ratio);
  const still = isStill(meme);
  usePlaying(player, film, still, wordsOf(saved) !== "");

  const save = (label: string, make: Making) => {
    finish();
    setHeld(null);
    change(label, make);
  };
  const opening = film.frames - (picture?.frames ?? film.frames);
  const mute = () => save(meme.muted ? "Sound on" : "Sound off", (now) => ({ ...now, muted: !meme.muted }));
  const layouts = LAYOUTS.filter((one) => needsPicture(one) === Boolean(picture) && (!needsClip(one) || !still));

  usePlayerKeys(player);
  useCommands([
    { id: "meme-back", title: "Back to all of them", group: "Memes", keys: "escape", run: onBack },
    ...round.slice(0, 9).map((each, index) => ({ id: `meme-${index + 1}`, title: `Pick number ${index + 1}`, group: "Memes", keys: String(index + 1), run: () => onPick(each) })),
    ...(still ? [] : [{ id: "meme-mute", title: "Sound on or off", group: "Memes", keys: "m", wins: true, run: mute }]),
  ]);

  const crop = canCrop(meme);
  return (
    <div className="bench" style={{ "--ratio": ratio }}>
      <nav className="bench-side" aria-label="The others">
        <IconButton label="Back to all of them" keys="escape" icon={<ArrowLeft />} onClick={onBack} />
        <ul>
          {round.map((each) => (
            <Small key={each.id} cut={each} isHere={each.id === cut.id} onPick={() => onPick(each)} />
          ))}
        </ul>
      </nav>
      <div className="bench-area">
        <div ref={share} className="bench-frame">
          <Playing player={player} film={film} />
          <div
            className="bench-pull"
            data-crops={crop.x || crop.y ? "" : undefined}
            onPointerDown={(event) => {
              if (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable) document.activeElement.blur();
              dragPicture(event, {
                focus: picture?.focus ?? { x: 50, y: 50 },
                spare: picture ? spareOf(picture.ratio, ratio) : { x: 1, y: 1 },
                onMove: (focus, done) => {
                  if (!picture || !(crop.x || crop.y)) return;
                  const make = withPicture({ focus });
                  if (done) save("Move the picture", make);
                  else setHeld({ make });
                },
                onClick: () => !still && player.toggle(),
              });
            }}
          />
          <Words
            player={player}
            meme={meme}
            fps={fps}
            asked={asked}
            onWords={type}
            onTyping={() => {
              began.current ??= saved;
              caret.enter();
              onWriting(true);
            }}
            onLeave={() => {
              finish();
              rescue.leave();
              caret.leave();
              began.current = undefined;
              onWriting(false);
            }}
            onPlace={(slot, spot) => save("Move the words", (now) => ({ ...now, places: { ...now.places, [slot]: spot } }))}
          />
        </div>
      </div>
      <div className="bench-tools">
        {met && (
          <Theirs
            words={met}
            onKeep={() => setMet(null)}
            onTake={() => {
              finish();
              change("Use the other words", (now) => ({ ...now, words: { ...now.words, ...met } }));
              setMet(null);
              setAnswers((before) => before + 1);
            }}
          />
        )}
        {asset && picture && !still && (
          <div className="meme-time">
            {opening > 0 && (
              <BareButton
                type="button"
                className="meme-opening"
                onClick={() => {
                  player.pause();
                  player.seek(0);
                }}
              >
                {wordsOf(meme) || "Words first"}
              </BareButton>
            )}
            <Trim
              asset={asset}
              picture={picture}
              total={total}
              fps={fps}
              moments={moments ?? []}
              player={player}
              offset={opening}
              onTrim={(span, at, done) => {
                const make = withPicture(span);
                if (done) {
                  save("Trim the clip", make);
                  player.seek(opening);
                  player.play();
                  return;
                }
                setHeld({ make });
                player.pause();
                // The film follows in the next render, and until then this frame may be past its end.
                requestAnimationFrame(() => player.seek(opening + at - span.in));
              }}
            />
          </div>
        )}
        <div className="bench-actions">
          <SegmentedControl label="Shape" value={meme.shape} options={SHAPES.map((value) => ({ value, label: SHAPE_NAMES[value] }))} onChange={(shape) => save(`Make it ${SHAPE_NAMES[shape].toLowerCase()}`, (now) => ({ ...now, shape }))} />
          <MenuButton
            label="Say it another way"
            icon={<LayoutTemplate />}
            items={layouts.map((one) => ({ id: one, label: LAYOUT_NAMES[one], checked: one === layout, onSelect: () => save(LAYOUT_NAMES[one], (now) => relayout(now, one)) }))}
          />
          {!still && !asset?.data.silentOnly && (
            <Button look="quiet" icon={meme.muted ? <VolumeX /> : <Volume2 />} aria-pressed={meme.muted} data-tip={meme.muted ? "Play its sound" : "Mute it"} data-tip-keys="m" onClick={mute}>
              {meme.muted ? "Muted" : "Sound on"}
            </Button>
          )}
          <FileButtons
            cutToTake={() => {
              finish();
              return current.current;
            }}
            preset={still ? "picture" : "master"} mime={still ? "image/png" : "video/mp4"} />
        </div>
      </div>
    </div>
  );
}

type Making = (meme: Meme) => Meme;

const isUsable = (store: Store, { picture }: Meme): boolean => !picture || store.get("asset", picture.assetId) !== undefined;

/**
 * What he wrote on a picture that somebody deleted. The picture stays while his caret is in it, but the
 * meme goes when he leaves. So from the next save on, his words are also with the wish for the next ones.
 */
function useRescue(projectId: string | null, assetId: string | undefined) {
  const store = useStore();
  const lines = useRef<Record<string, string>>({});
  /** What it put there before, which the next save replaces. */
  const put = useRef("");
  const run = useCallback((): boolean => {
    const words = Object.values(lines.current).map((line) => line.trim()).filter(Boolean).join("\n");
    // The page may still have a picture that the studio has not.
    const isGone = assetId !== undefined && (store.get("asset", assetId) === undefined || store.replica.serverCopy(assetId)?.deleted === true);
    if (!isGone || words === put.current) return true;
    if (!projectId) return false;
    const wish = readWords(projectId);
    const others = put.current && wish.endsWith(put.current) ? wish.slice(0, -put.current.length).trimEnd() : wish;
    keepWords(projectId, [others, words].filter(Boolean).join("\n"));
    if (!put.current) store.say("That picture is gone. Your words are under the others.");
    put.current = words;
    return true;
  }, [store, projectId, assetId]);
  const keep = (typed: Readonly<Record<string, { words: string }>>): boolean => {
    for (const [slot, { words }] of Object.entries(typed)) lines.current[slot] = words;
    return run();
  };
  const leave = useCallback(() => {
    run();
    lines.current = {};
    put.current = "";
  }, [run]);
  return { keep, leave };
}

/** Keeps a meme and its picture on the page while his caret is in it, even when somebody deletes one of them. */
function usePins(...ids: (string | undefined)[]) {
  const store = useStore();
  const inside = useRef(false);
  const release = useRef<(() => void)[]>([]);
  const key = ids.filter(Boolean).join();
  const pin = useCallback(() => {
    const before = release.current;
    release.current = inside.current && key ? key.split(",").map((id) => store.pin(id)) : [];
    for (const letGo of before) letGo();
  }, [store, key]);
  useEffect(() => {
    pin();
    return () => {
      for (const letGo of release.current) letGo();
      release.current = [];
    };
  }, [pin]);
  const move = (isInside: boolean) => () => {
    inside.current = isInside;
    pin();
  };
  return { enter: move(true), leave: move(false) };
}

const withPicture = (part: Partial<Picture>): Making => (meme) => (meme.picture ? { ...meme, picture: { ...meme.picture, ...part } } : meme);

/** What somebody else wrote on a line while he was in it. It outlives this page, because nobody has looked at it yet. */
const waiting = new Map<string, Record<string, string>>();

function useMet(rootId: string) {
  const [met, setMet] = useState(waiting.get(rootId) ?? null);
  const keep = (words: Record<string, string> | null) => {
    if (words) waiting.set(rootId, words);
    else waiting.delete(rootId);
    setMet(words);
  };
  return [met, keep] as const;
}

/** His words stay on the picture. The others are here until he picks. */
function Theirs({ words, onKeep, onTake }: { words: Record<string, string>; onKeep: () => void; onTake: () => void }) {
  // A press here must not take the caret out of the words.
  const keepCaret = (event: React.MouseEvent) => event.preventDefault();
  return (
    <div className="meme-theirs" role="alertdialog" aria-label="Two versions of these words">
      <p>
        These words changed while you were writing: <q>{Object.values(words).filter((each) => each.trim()).join(" / ") || "nothing at all"}</q>
      </p>
      <Button onMouseDown={keepCaret} onClick={onKeep}>
        Keep mine
      </Button>
      <Button look="quiet" onMouseDown={keepCaret} onClick={onTake}>
        Use theirs
      </Button>
    </div>
  );
}

type WordsProps = { player: FilmPlayer; meme: Meme; fps: number; asked: string; onWords: (slot: string, words: string, base: string) => void; onTyping: () => void; onLeave: () => void; onPlace: (slot: string, spot: { x: number; y: number }) => void };

/** The words, over the film and for as long as the film has them. */
function Words({ player, meme, fps, asked, onWords, onTyping, onLeave, onPlace }: WordsProps) {
  const frame = useFrame(player);
  const [isIn, setIn] = useState(false);
  const sign = writeMeme(meme, fps).signs[0];
  // A line he is in stays, wherever the film is and whatever the layout became.
  if (!sign || (!isIn && frame >= sign.at + sign.frames)) return null;
  const hints = Object.fromEntries(Object.keys(meme.words).map((slot) => [slot, HINTS[slot] ?? "Your words"]));
  return (
    <LiveCard
      card={{ template: sign.template, text: sign.text, overlay: true }}
      hints={hints}
      asked={asked}
      onWords={onWords}
      onLeave={() => {
        setIn(false);
        onLeave();
      }}
      onTyping={() => {
        setIn(true);
        onTyping();
        if (meme.layout !== "open") return;
        // Words that leave after two seconds can't leave while he types, however short he makes them.
        player.pause();
        player.seek(0);
      }}
      {...(canMoveWords(meme.layout) && { onPlace })}
    />
  );
}

/** It plays when he gets here by a click, over and over, with its own sound. A page that just opened stays quiet. */
function usePlaying(player: FilmPlayer, film: Film, still: boolean, hasWords: boolean): void {
  const isNew = useRef(true);
  const { frames } = film;
  useEffect(() => player.setFilm(film), [player, film]);
  useEffect(() => {
    player.setMuted(false);
    if (still) return;
    player.loop({ at: 0, frames });
    if (!isNew.current) return;
    isNew.current = false;
    const mayPlay = !("userActivation" in navigator) || navigator.userActivation.hasBeenActive;
    if (hasWords && mayPlay) {
      player.play();
      return;
    }
    // With nothing written yet it waits on its first frame, where the words go.
    player.pause();
    player.seek(0);
  }, [player, frames, still]);
}
