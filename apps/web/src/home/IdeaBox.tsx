import "./idea.css";
import "./idea-page.css";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { campaignsOf } from "../campaigns/campaigns";
import { canTalk, isAllSaid, leaveWordsOut, settleWords, TalkButton, TalkNote, talkingPrompt, useTalk } from "../memo";
import { leaveFrom, prefersReducedMotion } from "../motion";
import { isScript } from "../writers/own-script";
import { canTell, type Goal, goalForIdea, rememberProduct } from "../products/for-idea";
import { ProductMark } from "../products/Mark";
import { NEW, type Product, productsOf } from "../products/products";
import type { DataOf } from "../protocol";
import { preload, roomIn } from "../shell/rooms";
import { go, pageHref } from "../shell/router";
import { isTouch } from "../shell/touch";
import { same, useSelect, useStore } from "../store";
import { AskWord, Button, IconButton, InlineText, KeyHint, type MenuItem, SegmentedControl } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowRight, FileText, Link, Palette, Upload, X } from "../ui/icons";
import { BRIEF_ACCEPT, bringBrief } from "./brief";
import { canPitch, captureIdea, type Draft, followIdea, isMemeStuff, isSilent, isWatched, linkIn, titleFrom } from "./capture";
import { tidyPaste } from "./clean-paste";
import { addMore, keepDraft, lookForMore, savedDraft, type SavedDraft } from "./draft";
import { useEndInSight } from "./end-in-sight";
import { forgetPage, rememberPage, wasPage } from "./page-open";
import { nameOf, PageFoot, READING, WITHOUT } from "./PageFoot";
import { openForSaid, rememberSaid, type Said } from "./take-back";

const TYPES: { value: DataOf<"project">["type"]; label: string }[] = [
  { value: "commercial", label: "Video / Film" },
  { value: "presentation", label: "Presentation" },
  { value: "image", label: "Image" },
  { value: "meme", label: "Meme" },
];

/** `goes` is where he sent it himself. */
type Unsent = Omit<Said, "hasChosen" | "isSwitchOn" | "isScript">;

const EMPTY: Unsent = { text: "", type: "commercial", links: [], files: [], hasWriters: true };
const WRITERS_KEY = "alm.writers";
/** Where words he says to an idea box go, the one on Home and the one on the sheet. */
const BOX = "idea";

const isNothing = ({ text, links, files }: Unsent): boolean => text.trim() === "" && links.length + files.length === 0;

/** Half an idea survives a reload too. */
function firstDraft(): Unsent {
  const saved = savedDraft();
  try {
    return { ...EMPTY, ...saved, hasWriters: localStorage.getItem(WRITERS_KEY) !== "off" };
  } catch {
    return { ...EMPTY, ...saved };
  }
}

/** He turns the writers off once, and they stay off. */
function keepWriters(hasWriters: boolean): void {
  try {
    localStorage.setItem(WRITERS_KEY, hasWriters ? "on" : "off");
  } catch {
    // It holds until the page closes.
  }
}

type IdeaBoxProps = {
  onCapture?: () => void;
  /** Lights the beam behind the box. */
  onActive?: (active: boolean) => void;
  /** More than a few lines get the whole page, and this makes room for it. Without it the box only grows. */
  onPage?: (isPage: boolean) => void;
  /** He goes to another page from here. */
  onLeave?: () => void;
  autoFocus?: boolean;
};

/** The first thing on Home. It has focus on load. Return captures a line, and in anything longer it makes a new one. */
export function IdeaBox({ onCapture, onActive, onPage, onLeave, autoFocus = true }: IdeaBoxProps) {
  const store = useStore();
  const [draft, setDraft] = useState(firstDraft);
  /** Until it is captured, Cmd+Z belongs to these words and not to the studio. */
  const [writing, setWriting] = useState(false);
  const [hasChosen, setChosen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, type, links, files, hasWriters, goes, was } = draft;
  const { talking, ...talk } = useTalk({ box: BOX, field, save: (all) => keepDraft({ text: all, goes, was, isOpen: true }), isMain: true, hasParagraphs: true });
  /** What he has begun in another window, and not here. */
  const [more, setMore] = useState<SavedDraft>();
  const size = useSize(text);
  const products = useSelect(productsOf, same);
  const campaigns = useSelect((each) => productsOf(each).flatMap(({ id }) => campaignsOf(each, id)));
  const { product, campaign } = useSelect((each) => goalForIdea(each, text, goes, was), same);
  const started = !isNothing(draft);
  /** From the moment it listens, so he sees how to finish and nothing moves when the first words land. */
  const isActive = started || talking.phase === "listening" || talking.waiting > 0;

  /** He put it aside, or comes back to one from before. A press on its first lines opens it again. */
  const [isAside, setAside] = useState(() => onPage !== undefined && !wasPage());
  const isLong = size === "page";
  const isPage = onPage !== undefined && isLong && !isAside;
  // The next one opens by itself, and so does this one when he talks to it.
  if (isAside && (!isLong || talking.phase !== "off")) setAside(false);
  /** A headline. Return sends it, and in anything longer it is a new line like everywhere else. */
  const isLine = size === "line" && !text.includes("\n");
  const line = useRef<HTMLDivElement>(null);
  useGlide(line, isPage);
  const toEnd = useEndInSight(line);
  useLayoutEffect(() => onPage?.(isPage), [onPage, isPage]);
  // Whatever put words at the end, such as a paste or his voice, he sees the last of them. What is under them may just have grown.
  const isTalking = talking.phase !== "off" || talking.waiting > 0;
  useLayoutEffect(() => {
    const element = field.current;
    if (!isPage || !element || element.selectionEnd !== element.value.length) return;
    if (document.activeElement === element || isTalking) toEnd();
  }, [text, isPage, isTalking, toEnd]);
  useEffect(() => {
    if (!isPage) return undefined;
    rememberPage();
    return forgetPage;
  }, [isPage]);
  const putAside = () => {
    field.current?.blur();
    setAside(true);
  };

  // Before the paint, so that what makes room for the choices moves in the frame they appear.
  useLayoutEffect(() => onActive?.(isActive), [onActive, isActive]);
  /** No other window may go on with this before all he said is here. */
  const isOpen = !isAllSaid(talking) || talking.isMissing;
  useEffect(() => void keepDraft({ text, goes, was, isOpen }), [text, goes, was, isOpen]);
  // With nothing left of it, the next one starts fresh. What he chose before the first word is about the idea that comes, so it stays.
  const wasStarted = useRef(started);
  useEffect(() => {
    const isOver = wasStarted.current && !started;
    wasStarted.current = started;
    if (isOver) setDraft((old) => ({ ...old, goes: undefined, was: undefined }));
  }, [started]);
  // By the time he presses Return, the room is there.
  useEffect(() => {
    const room = roomIn(type, "script");
    if (started && hasWriters && room) void preload(room.load);
  }, [started, hasWriters, type]);

  const change = (update: Partial<typeof draft>) => setDraft((old) => ({ ...old, ...update }));
  const pick = (chosen: Product | null, campaignId: string | null = null) => {
    change({ goes: chosen && { id: chosen.id, campaignId } });
    rememberProduct(chosen?.id ?? null);
  };
  /** Reading a brief takes a moment. What he sends meanwhile waits for it, or it would be for no kit. */
  const [isReading, setReading] = useState(false);
  const briefs = useRef<HTMLInputElement>(null);
  /** What it said when they pressed. ALM's own guess can be another one by the time they have found the file. */
  const briefFor = useRef<Goal>(undefined);
  const chooseBrief = (goal: Goal) => {
    briefFor.current = goal;
    briefs.current?.click();
  };
  const addBrief = async (added: readonly File[]) => {
    if (added.length === 0) return;
    const goal = briefFor.current ?? { product, campaign };
    briefFor.current = undefined;
    setReading(true);
    try {
      const id = await bringBrief(store, added, { product: goal.product, campaign: goal.campaign, title: titleFrom(text) });
      if (!id) return;
      change({ goes: { id, campaignId: goal.campaign?.id ?? null } });
      rememberProduct(id);
    } finally {
      setReading(false);
    }
  };
  /** His words wait in the box meanwhile. */
  const buildKit = () => {
    onLeave?.();
    go(pageHref("products", NEW));
  };
  const attach = (added: readonly File[]) => {
    // With words already there it illustrates them, and they stay what they were.
    setDraft((old) => ({ ...old, ...(!started && !hasChosen && isMemeStuff(added) && { type: "meme" as const }), files: [...old.files, ...added.map((file) => ({ file }))] }));
  };

  /** He pressed Return before this device heard from the studio, which takes a moment and only once. */
  const isAbleToTell = useSelect((each) => canTell(each) || each.status === "offline" || goes !== undefined);
  const [waiting, setWaiting] = useState<Partial<Draft>>();
  /** The last words may name what it is for, so nothing goes anywhere without them. */
  const isAllHere = isAllSaid(talking) && !isReading;
  const capture = (more: Partial<Draft> = {}) => {
    talk.stop();
    if (!isAbleToTell || !isAllHere) {
      setWaiting(more);
      return;
    }
    setWaiting(undefined);
    const { goes: _, was: __, ...said } = draft;
    const what: Draft = { ...said, product, campaign, ...more };
    const typed = field.current?.getBoundingClientRect();
    const id = captureIdea(store, what);
    if (!id) return;
    const { product: its, campaign: within, ...sent } = what;
    rememberSaid(store, id, { ...sent, goes: goes ?? (within && its && { id: its.id, campaignId: within.id }), was: its?.id ?? null, hasChosen, isSwitchOn: hasWriters });
    // Now, not in an effect. The sheet closes before an effect would run, and Home would show them again.
    keepDraft({ text: "" });
    talk.forget();
    settleWords(BOX);
    // The words go up to the page they are written on, or shrink into the new film's cover.
    if (typed && isWatched(what)) {
      // As large as a letter, and not as the box, which has another shape there and would stretch them.
      const letter = Number.parseFloat(getComputedStyle(field.current ?? document.body).fontSize);
      leaveFrom(`idea:${id}`, { left: typed.left, top: typed.top, width: letter, height: letter });
    }
    else if (typed) leaveFrom(`stage:${id}`, { left: typed.left, top: typed.top, width: 240, height: 135 });
    setDraft({ ...EMPTY, ...(hasChosen && { type }), hasWriters });
    setWriting(false);
    if (field.current) {
      field.current.value = "";
      field.current.focus();
    }
    onCapture?.();
    followIdea(id, what);
  };

  /** Goes up when the words are put in from outside, which he asked for with the caret in them. */
  const [revision, setRevision] = useState(0);
  const inside = useRef(draft);
  useLayoutEffect(() => {
    inside.current = draft;
  });
  // Cmd+Z after Return brings all of it back, and redo takes it away again.
  useLayoutEffect(
    () =>
      openForSaid({
        isEmpty: () => isNothing(inside.current),
        holds: ({ text, links, files }) => same([text, links], [inside.current.text, inside.current.links]) && files.length === inside.current.files.length && files.every(({ file }, index) => inside.current.files[index]?.file === file),
        put: (what) => {
          // Which button he pressed was for that one time. Taken back, his words are an idea again.
          const { hasChosen: hadChosen, isSwitchOn, isScript: _, ...unsent } = what ?? { ...EMPTY, hasChosen: false, isSwitchOn: inside.current.hasWriters, isScript: false };
          setDraft({ ...unsent, hasWriters: isSwitchOn });
          setChosen(hadChosen);
          setWriting(false);
          setAside(false);
          setRevision((old) => old + 1);
        },
      }),
    [],
  );
  useLayoutEffect(() => {
    const element = field.current;
    // On a phone this would bring up the keyboard.
    if (revision === 0 || !element || isTouch()) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [revision]);

  /** Words from another window. Nothing takes the focus for them, but where it is, the caret goes behind them. */
  const putIn = ({ text, goes, was }: SavedDraft) => {
    setDraft((old) => ({ ...old, text, goes, was }));
    setWriting(false);
    talk.forget();
    if (document.activeElement === field.current) setRevision((old) => old + 1);
  };
  const come = (isBack: boolean) => {
    const canTake = () => {
      const { text, goes, was, links, files } = inside.current;
      // What is attached is only here, and so is what he is saying.
      if (field.current?.value !== text || links.length + files.length > 0 || isOpen) return "nothing";
      keepDraft({ text, goes, was });
      // He has begun when he said what it is for, and choosing a brief takes him to another window and back.
      return isBack && text.trim() === "" && goes === undefined ? "all" : "same";
    };
    void lookForMore(canTake).then(({ goesOn, more: found }) => {
      if (goesOn) putIn(goesOn);
      setMore(found);
    });
  };
  const latestCome = useRef(come);
  useLayoutEffect(() => {
    latestCome.current = come;
  });
  useEffect(() => {
    latestCome.current(false);
    const onFront = () => document.hidden || latestCome.current(true);
    window.addEventListener("focus", onFront);
    document.addEventListener("visibilitychange", onFront);
    return () => {
      window.removeEventListener("focus", onFront);
      document.removeEventListener("visibilitychange", onFront);
    };
  }, []);

  const latest = useRef(capture);
  useEffect(() => {
    latest.current = capture;
  });
  useEffect(() => {
    if (!waiting || !isAllHere) return;
    // Something is missing, and he should see that before it goes.
    if (talking.isMissing) setWaiting(undefined);
    else if (isAbleToTell) latest.current(waiting);
  }, [waiting, isAbleToTell, isAllHere, talking.isMissing]);

  const canStart = canPitch(type);
  /** Beside a page there is no switch, because its two buttons say which it is. */
  const start = () => capture(canStart ? { hasWriters: true } : {});
  const looksWritten = useMemo(() => isPage && isScript(text), [isPage, text]);
  const goals: readonly MenuItem[] = [
    ...products.flatMap((each) => [
      { id: each.id, label: each.name, icon: <ProductMark product={each} />, checked: product?.id === each.id && !campaign, onSelect: () => pick(each) },
      // Its campaigns stand under it, or he would have to open a second menu for them.
      ...campaigns.filter(({ data }) => data.productId === each.id).map(({ id, data }) => ({ id, label: `${each.name}, ${data.name}`, icon: <ProductMark product={each} />, checked: campaign?.id === id, onSelect: () => pick(each, id) })),
    ]),
    { id: "none", label: "No Brand Kit", checked: !product, divide: products.length > 0, onSelect: () => pick(null) },
    ...(product ? [{ id: "add-brief", label: `Add a brief to ${nameOf(product, campaign)}`, icon: <Upload />, divide: true, onSelect: () => chooseBrief({ product, campaign }) }] : []),
    { id: "brief", label: "Upload a brief for a new Brand Kit", icon: <Upload />, divide: !product, onSelect: () => chooseBrief({ product: undefined }) },
    { id: "build", label: "Build a Brand Kit with ALM", icon: <Palette />, onSelect: buildKit },
  ];

  return (
    <form
      className="idea"
      data-page={isPage ? "" : undefined}
      data-aside={isLong && onPage && !isPage ? "" : undefined}
      data-own-undo={writing ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        capture();
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const dropped = [...event.dataTransfer.files];
        // Dropped on an empty box, it is all there is to say. That is a meme, and one step.
        if (!started && !hasChosen && isMemeStuff(dropped)) capture({ type: "meme", files: dropped.map((file) => ({ file })) });
        else attach(dropped);
      }}
    >
      {isPage && (
        <header className="idea-head">
          <Button look="quiet" keys="escape" onClick={putAside}>
            Put it aside
          </Button>
        </header>
      )}
      <div className="idea-line" data-length={size} ref={line}>
        <InlineText
          ref={field}
          className="idea-text"
          label="A new idea"
          placeholder={talkingPrompt(talking) ?? "What’s the idea?"}
          multiline={!isLine}
          keepsBreaks
          value={text}
          revision={revision}
          // One from before waits with its first lines, or he would never see Home.
          autoFocus={autoFocus && !(isLong && isAside)}
          onFocus={() => {
            if (!isAside) return;
            setAside(false);
            // He pressed on its first lines, so it opens there.
            requestAnimationFrame(() => {
              if (line.current) line.current.scrollTop = 0;
            });
          }}
          onKeyDown={(event) => {
            // While he talks it ends that.
            if (event.key !== "Escape" || !isPage || talking.phase !== "off") return;
            event.preventDefault();
            putAside();
          }}
          onChange={(next, before) => {
            setWriting(true);
            talk.follow(before, next);
            change({ text: next });
          }}
          onSubmit={() => (isPage ? start() : capture())}
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files];
            const link = linkIn(event.clipboardData.getData("text"));
            if (pasted.length === 0 && !link) return tidyPaste(event);
            if (pasted.length > 0) attach(pasted);
            else if (link) change({ links: [...links, link] });
            event.preventDefault();
          }}
        />
        {canTalk() && <TalkButton talking={talking} isSending={waiting !== undefined} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
      </div>
      <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(BOX)} />
      {more && (
        <p className="idea-more">
          <span>Also here from another window: “{more.text}”</span>
          <Button
            look="quiet"
            onClick={() => {
              const all = addMore({ text, goes, was });
              if (all) putIn(all);
              setMore(undefined);
            }}
          >
            Add it here
          </Button>
        </p>
      )}
      {links.length + files.length > 0 && (
        <ul className="idea-attached">
          {files.map((each, index) => (
            <li key={`${each.file.name}-${each.file.size}-${each.file.lastModified}`}>
              <Attachment file={each.file} onRemove={() => change({ files: files.toSpliced(index, 1) })} />
              {each.file.type.startsWith("video/") && (
                <SoundChoice silent={isSilent(each, type)} onChange={(silent) => change({ files: files.with(index, { ...each, silent }) })} />
              )}
            </li>
          ))}
          {links.map((link, index) => (
            <li key={link} className="idea-link">
              <Link />
              <span>{link.replace(/^https?:\/\/(www\.)?/, "")}</span>
              <IconButton label="Remove link" icon={<X />} onClick={() => change({ links: links.toSpliced(index, 1) })} />
            </li>
          ))}
        </ul>
      )}
      <input
        ref={briefs}
        type="file"
        accept={BRIEF_ACCEPT}
        multiple
        hidden
        aria-label="Upload a brand or style brief"
        onChange={(event) => {
          const added = [...(event.target.files ?? [])];
          // Or the same file a second time would be no change.
          event.target.value = "";
          void addBrief(added);
        }}
      />
      {isPage ? (
        <PageFoot
          type={type}
          onType={(next) => {
            setChosen(true);
            change({ type: next });
          }}
          product={product}
          campaign={campaign}
          products={goals}
          isReading={isReading}
          canStart={canStart}
          isScript={looksWritten}
          act={canStart ? "Start the writers" : "Capture"}
          onAct={start}
          onKeep={() => capture({ hasWriters: false })}
          onScript={() => capture({ isScript: true })}
        />
      ) : (
      <div className="idea-options">
        <SegmentedControl
          label="What it will be"
          value={type}
          options={TYPES}
          onChange={(next) => {
            setChosen(true);
            change({ type: next });
          }}
        />
        <AskWord mark={product && !isReading && <ProductMark product={product} />} text={isReading ? READING : product ? `for ${nameOf(product, campaign)}` : WITHOUT} set={false} label="What it is for" items={goals} />
        {/* It has its place from the start, so nothing moves when the first words come. */}
        <div className="idea-go" inert={!isActive} data-shown={isActive ? "" : undefined}>
          {canStart && (
            <Button
              look="quiet"
              aria-pressed={hasWriters}
              onClick={() => {
                keepWriters(!hasWriters);
                change({ hasWriters: !hasWriters });
              }}
            >
              {hasWriters ? "Starts right away" : "Kept for later"}
            </Button>
          )}
          <BareButton type="submit" className="idea-send">
            Capture
            <KeyHint keys={isLine ? "enter" : "mod+enter"} />
            <ArrowRight />
          </BareButton>
        </div>
      </div>
      )}
    </form>
  );
}

type Size = "line" | "some" | "page";
const SIZES: readonly Size[] = ["line", "some", "page"];
/** A line is a headline. A minute of talk or a script is something to read. */
const sizeFor = (text: string): Size => (text.length > 220 || text.split("\n").length > 3 ? "page" : text.length > 90 ? "some" : "line");

/** Only gets smaller while he writes, or the text would jump each time he takes back a word. Empty, it starts over. */
function useSize(text: string): Size {
  const [size, setSize] = useState(() => sizeFor(text));
  const wanted = sizeFor(text);
  const next = text === "" || SIZES.indexOf(wanted) > SIZES.indexOf(size) ? wanted : size;
  if (next !== size) setSize(next);
  return next;
}

/** The words glide to the middle of the page and back, with the caret in them, and never jump there. */
function useGlide(element: RefObject<HTMLElement | null>, isPage: boolean): void {
  const before = useRef<{ isPage: boolean; left: number; top: number }>(undefined);
  useLayoutEffect(() => {
    const words = element.current;
    if (!words) return;
    const { left, top } = words.getBoundingClientRect();
    const last = before.current;
    before.current = { isPage, left, top };
    if (!last || last.isPage === isPage || prefersReducedMotion()) return;
    words.animate?.([{ transform: `translate(${last.left - left}px, ${last.top - top}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  });
}

function SoundChoice({ silent, onChange }: { silent: boolean; onChange: (silent: boolean) => void }) {
  return (
    <Button look="quiet" aria-pressed={!silent} onClick={() => onChange(!silent)}>
      {silent ? "Sound will be removed" : "Keeping its sound"}
    </Button>
  );
}

function Attachment({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setAddress(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return (
    <>
      {address && file.type.startsWith("image/") ? (
        <img src={address} alt={file.name} />
      ) : address && file.type.startsWith("video/") ? (
        <video src={address} aria-label={file.name} muted playsInline autoPlay loop />
      ) : (
        <span className="idea-link">
          <FileText />
          <span>{file.name}</span>
        </span>
      )}
      <IconButton label={`Remove ${file.name}`} icon={<X />} onClick={onRemove} />
    </>
  );
}
