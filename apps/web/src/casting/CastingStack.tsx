import "../cards/cards.css";
import "./casting.css";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { boxOf } from "../cards/cards";
import { keepFocus, useHeld } from "../cards/hands";
import { noteOn, useCardNote } from "../cards/keep";
import { type Gone, Leaving, likenessOf } from "../cards/Leaving";
import { standingOf } from "../cards/note";
import { DRAWN_MS } from "../cards/Row";
import { inWords, madeWhen } from "../cards/stack";
import { frontOf } from "../cast/making";
import { useSwipe } from "../cards/swipe";
import { useCards } from "../cards/use-cards";
import { finishUndo } from "../crew/ask";
import { talkingNow, useTalking } from "../memo";
import { useCommands, useOnlyKeysOf } from "../shell/commands";
import { useCover } from "../shell/cover";
import { moveTo, useSpot } from "../shell/router";
import { useEntity, useStore } from "../store";
import { scenesOf } from "../story/read";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowLeft, Check, ChevronLeft, RefreshCw } from "../ui/icons";
import { KeyHint } from "../ui/KeyHint";
import { CastPicker, faceOf } from "./CastPicker";
import { castingFor, type PersonCard as Card, sinceWhen } from "./casting";
import { type PersonActions, PersonCard, shapeFor } from "./PersonCard";
import { failedFor, type Person, putInPlace, takenFromCast, waitedFor } from "./people";
import { does, is } from "../ui/is";

const GROUP = "New people";
/** How loud a quiet room is, from 0 to 1. */
const SILENT = 0.08;
const WALL_MS = 900;
const list = new Intl.ListFormat("en", { type: "conjunction" });

const waitingOf = (stack: readonly Card[]): string[] => {
  const place = ({ isBack, turn }: Card) => (isBack ? -1 : turn);
  return stack.filter(({ state }) => state === "waiting").sort((a, b) => place(a) - place(b)).map(({ id }) => id);
};

/** Whoever a script brought, one at a time. He says yes, or what is off, and their scenes are drawn from that. */
export function CastingStack({ projectId }: { projectId: string }) {
  const store = useStore();
  const casting = castingFor(store, projectId);
  const project = useEntity("project", projectId);
  const stack = useCards(() => casting.stack);
  const at = useSpot((spot) => spot.card);
  const shown = stack.find(({ id }) => id === at);
  const person = useEntity("character", shown?.id);
  const [first] = waitingOf(stack);
  const root = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const actions = useRef<PersonActions>(null);
  const somebody = useRef<HTMLButtonElement>(null);
  const seen = useRef<string[]>([]);
  const [gone, setGone] = useState<Gone[]>([]);
  const [isBefore, setBefore] = useState(false);
  const [isPicking, setPicking] = useState(false);
  useCover(root);
  useOnlyKeysOf(GROUP);
  useEffect(() => {
    casting.tellCrew("open");
    return () => casting.tellCrew("close");
  }, [casting]);
  // With no card up, the next one that is there opens by itself.
  useLayoutEffect(() => {
    if (!shown && first) moveTo({ card: first });
  }, [shown, first]);

  // He has said something about everybody, so he sees on the wall what comes of it. The slate has its moment first.
  const isOver = !shown && stack.every(({ state }) => state === "ready");
  useEffect(() => {
    if (!isOver) return undefined;
    const timer = setTimeout(() => moveTo({ view: undefined, card: undefined }), WALL_MS);
    return () => clearTimeout(timer);
  }, [isOver]);

  const note = useCardNote(shown?.id ?? "");
  const talking = useTalking(boxOf(shown?.id ?? ""));
  const hasPicture = useCards(() => person !== undefined && casting.upOf(person) !== undefined);
  /** He has said yes to them, and looks at another picture of them. He can go over to that one. */
  const isOther = useCards(() => shown?.state === "ready" && shown.isCast && person !== undefined && person.data.stage !== "extra" && casting.upOf(person)?.assetId !== frontOf(person.data) && hasPicture);
  const canRetry = useCards(() => shown?.trouble !== undefined && person !== undefined && failedFor(store, projectId, person) !== undefined);
  const lit = litOf();

  /** The button that Return presses. None while nobody can tell what he wants. */
  function litOf(): "go" | "again" | "next" | undefined {
    if (isOther) return "go";
    if (shown?.state === "making" || shown?.state === "ready") return "next";
    const { waiting, isPicture, isUnclear } = standingOf(note);
    if (waiting.length > 0 || talking.waiting > 0) return isPicture || note.marks.length > 0 || !hasPicture ? "again" : "go";
    // Nothing came of it, and one more press tries it again. One that waits for room comes by itself.
    if (canRetry && !isPicture && note.heard.length === 0) return "again";
    if (isUnclear) return note.heard.length === 0 && talking.phase === "listening" ? "again" : undefined;
    return isPicture || !hasPicture ? "again" : "go";
  }

  const show = (id: string | undefined, isBack = false) => {
    if (!isBack && shown && id !== shown.id) seen.current.push(shown.id);
    setPicking(false);
    moveTo({ card: id });
  };
  const leave = (isYes: boolean, become: () => void) => {
    if (!shown || !person) return;
    const element = card.current;
    const next = waitingOf(stack).find((id) => id !== shown.id);
    if (element) {
      const to = row.current?.querySelector(`[data-scene="${CSS.escape(shown.id)}"]`)?.getBoundingClientRect();
      const last: Gone = { key: performance.now(), ...likenessOf(element), to, isReady: isYes, number: stack.indexOf(shown) + 1, film: person.data.name, take: 1 };
      setGone((all) => [...all.slice(-1), last]);
    }
    become();
    show(next);
  };
  const isHis = shown?.state === "waiting" || isOther;
  const yes = () => shown && isHis && hasPicture && leave(true, () => casting.leave(shown.id, "ready"));
  const again = () => shown && isHis && leave(false, () => casting.leave(shown.id, "again"));
  const extra = () => shown && person?.data.stage === "mockup" && leave(false, () => casting.extra(shown.id));
  const later = () => {
    if (!shown) return;
    if (isHis && waitingOf(stack).length === 1) return void card.current?.animate?.([{ translate: "0" }, { translate: "14px" }, { translate: "0" }], { duration: 180 });
    leave(false, () => isHis && casting.later(shown.id));
  };
  const back = () => {
    const known = new Set(stack.map(({ id }) => id));
    for (let id = seen.current.pop(); id; id = seen.current.pop()) if (known.has(id) && id !== shown?.id) return show(id, true);
  };
  const toScenes = () => moveTo({ view: "cards", card: undefined });
  const goOn = () => {
    if (!shown) return toScenes();
    if (!lit) return;
    if (lit === "next") return leave(false, () => undefined);
    const { phase, waiting, level } = talkingNow(boxOf(shown.id));
    const isOpen = waiting > 0 || (phase === "listening" && level > SILENT) || standingOf(noteOn(shown.id)).waiting.length > 0;
    leave(lit === "go" && !isOpen, () => casting.leave(shown.id, isOpen || phase === "listening" ? (hasPicture ? "lit" : "again") : lit === "go" ? "ready" : "again"));
  };
  const plays = (other: Person) => {
    if (!person) return;
    leave(true, () => putInPlace(store, projectId, person, other));
  };
  const undo = async () => {
    const step = store.steps.at(-1);
    const last = casting.lastDone;
    const isOfLast = last?.is === "said" && step && noteOn(last.id).answers?.some(({ changeIds }) => changeIds.includes(step.changeId));
    if (last && (!step || isOfLast || last.at >= madeWhen(step.changeId))) {
      if (last.id !== shown?.id) show(last.id);
      if (last.is === "made") return void casting.unmake();
      if (await casting.takeBack(last.id)) return;
    }
    const undone = store.undo();
    if (!undone) return;
    finishUndo(store, undone);
    const about = undone.ops.map(({ id }) => store.get("character", id)?.id).find(Boolean);
    if (about && about !== shown?.id) show(about);
  };
  const leaveAll = () => moveTo({ view: undefined, card: undefined });

  useCommands([
    { id: "casting-on", title: "Press the button that is lit", group: GROUP, keys: "enter", wins: true, run: goOn },
    { id: "casting-extra", title: "Just an extra", group: GROUP, keys: "e", wins: true, run: () => void extra() },
    { id: "casting-somebody", title: "That’s somebody I have", group: GROUP, keys: "s", wins: true, run: () => setPicking(true) },
    { id: "casting-later", title: "Later", group: GROUP, keys: "l", wins: true, run: later },
    { id: "casting-back", title: "Back to the card before", group: GROUP, keys: "arrowleft", wins: true, run: back },
    { id: "casting-hear", title: "Hear them", group: GROUP, keys: "space", wins: true, run: () => actions.current?.hear() },
    { id: "casting-write", title: "Write what should change", group: GROUP, keys: "n", wins: true, run: () => actions.current?.write() },
    ...[1, 2, 3].map((number) => ({ id: `casting-${number}`, title: `Version ${number}`, group: GROUP, keys: String(number), wins: true, run: () => actions.current?.pick(number - 1) })),
    { id: "casting-undo", title: "Take back the last thing", group: GROUP, keys: "mod+z", wins: true, run: () => void undo() },
    { id: "casting-leave", title: "The wall", group: GROUP, keys: "escape", wins: true, run: leaveAll },
  ]);
  useHeld("b", setBefore);
  const { swipe, handlers } = useSwipe(card, (way) => (way === "up" ? yes() : way === "side" ? later() : back()));
  const behind = Math.min(2, waitingOf(stack).filter((id) => id !== shown?.id).length);

  return (
    <div className="cards casting" ref={root} role="region" aria-label={GROUP} style={{ "--one": shapeFor(store, person) }}>
      <nav className="cards-top">
        <BareButton type="button" onPointerDown={keepFocus} onClick={leaveAll}><ChevronLeft /><span>Wall</span><KeyHint keys="escape" /></BareButton>
        <h1>{project?.data.title}</h1>
        <BareButton type="button" onPointerDown={keepFocus} onClick={toScenes}><span>The scenes</span></BareButton>
      </nav>
      <Faces ref={row} projectId={projectId} stack={stack} current={person?.id} onPick={(id) => id !== person?.id && show(id)} />
      {person && shown ? (
        <>
          <main className="cards-stage" data-behind={behind} {...handlers}>
            <PersonCard key={person.id} ref={actions} box={card} person={person} casting={casting} isMaking={shown.state === "making"} isBefore={isBefore} swipe={swipe} onDone={goOn} />
          </main>
          <footer className="cards-acts">
            <BareButton type="button" className="cards-side" disabled={seen.current.length === 0} onPointerDown={keepFocus} onClick={back}><ArrowLeft />Back<KeyHint keys="arrowleft" /></BareButton>
            {person.data.stage === "mockup" && (
              <span className="casting-others">
                <BareButton type="button" ref={somebody} onClick={() => setPicking(true)}>That’s somebody I have<KeyHint keys="s" /></BareButton>
                <BareButton type="button" onPointerDown={keepFocus} onClick={() => void extra()} {...does("Lets them through as an extra in the background, who gets no sheet")}>Just an extra<KeyHint keys="e" /></BareButton>
              </span>
            )}
            {lit === "next" ? (
              <BareButton type="button" className="cards-big" data-lit="" onPointerDown={keepFocus} onClick={goOn}>{shown.state === "making" ? "Being drawn. Next" : "Next"}<KeyHint keys="enter" /></BareButton>
            ) : (
              <>
                <BareButton type="button" className="cards-big" data-lit={lit === "again" ? "" : undefined} onPointerDown={keepFocus} onClick={() => void again()} {...does("Has new versions of them drawn, with what the director said about them. It is free")}><RefreshCw />Make it again{lit === "again" && <KeyHint keys="enter" />}</BareButton>
                <BareButton type="button" className="cards-big" data-lit={lit === "go" ? "" : undefined} disabled={!hasPicture} onPointerDown={keepFocus} onClick={() => void yes()} {...does("Says yes to this version of them. Their sheet and their scenes are drawn from it")}><Check />Go{lit === "go" && <KeyHint keys="enter" />}</BareButton>
              </>
            )}
            <BareButton type="button" className="cards-side" onPointerDown={keepFocus} onClick={later} {...does("Puts them at the back, and goes to the next one")}>Later<KeyHint keys="l" /></BareButton>
          </footer>
          <CastPicker person={person} projectId={projectId} anchor={somebody} open={isPicking} onClose={() => setPicking(false)} onPick={plays} />
        </>
      ) : (
        <Done projectId={projectId} stack={stack} onScenes={toScenes} />
      )}
      {gone.map((each) => <Leaving key={each.key} gone={each} word="Go" onEnd={() => setGone((all) => all.filter((one) => one !== each))} />)}
    </div>
  );
}

/** What ALM says about whoever is new. `here` is how many of them have a picture. */
export function foundWords(n: number, here: number): string {
  const found = `I read the script and found ${n === 1 ? "one person who doesn’t exist yet" : `${inWords(n)} people who don’t exist yet`}.`;
  if (here === 0) return `${found} I’m sketching them now.`;
  return here < n ? `${found} Here ${here === 1 ? "is the first" : `are the first ${inWords(here)}`}, and the others are being sketched.` : `${found} Here is what they might look like.`;
}

type FacesProps = { projectId: string; stack: readonly Card[]; current: string | undefined; onPick: (id: string) => void; ref: RefObject<HTMLDivElement | null> };

/** All of them in small, and whom ALM took from the cast. */
function Faces({ projectId, stack, current, onPick, ref }: FacesProps) {
  const left = stack.filter(({ state }) => state !== "ready").length;
  const isNew = left === stack.length && stack.every(({ state, isCast }) => state === "waiting" && !isCast);
  return (
    <div className="cards-row" ref={ref}>
      <p role="status" data-all={left === 0 ? "" : undefined}>{left === 0 ? "Everybody is cast" : isNew ? <span className="casting-found">{foundWords(stack.length, stack.length)}</span> : <><strong>{left}</strong> left</>}</p>
      <ol>{stack.map((each) => <li key={each.id}><Small card={each} projectId={projectId} isCurrent={each.id === current} onPick={onPick} /></li>)}</ol>
      <Taken projectId={projectId} />
    </div>
  );
}

const WORDS = { waiting: "waits for you", moment: "one moment", making: "being drawn", ready: "cast" };

function Small({ card: { id, state }, projectId, isCurrent, onPick }: { card: Card; projectId: string; isCurrent: boolean; onPick: (id: string) => void }) {
  const store = useStore();
  const person = useEntity("character", id);
  const casting = castingFor(store, projectId);
  const face = useCards(() => person && faceOf(store, person, casting.upOf(person)?.assetId));
  const since = useCards(() => person && sinceWhen(store, projectId, person));
  if (!person) return null;
  return (
    <BareButton type="button" className="cards-small casting-small" {...is("character", id, "", WORDS[state])} {...does("Goes to their card")} data-scene={id} data-state={state} aria-current={isCurrent ? "step" : undefined} aria-label={`${person.data.name}: ${WORDS[state]}`} onPointerDown={keepFocus} onClick={() => onPick(id)}>
      {face ? <img src={face} alt="" draggable={false} /> : <span>{person.data.name}</span>}
      {state === "ready" && <i><Check /></i>}
      {state === "making" && <u key={since} style={{ animationDuration: `${DRAWN_MS}ms`, animationDelay: `${Math.min(0, (since ?? Date.now()) - Date.now())}ms` }} />}
    </BareButton>
  );
}

/** Whom ALM took from the cast by itself. One press takes somebody else. */
function Taken({ projectId }: { projectId: string }) {
  const store = useStore();
  const taken = useCards(() => takenFromCast(store, projectId).map(({ role, person }) => ({ role, id: person.id, name: person.data.name })));
  if (taken.length === 0) return null;
  return <div className="casting-taken">{taken.map(({ role, id, name }) => <TakenOne key={id} projectId={projectId} role={role} id={id} name={name} />)}</div>;
}

/** "talk show host" as he would say it. A name, or one with its article, stays. */
const roleWords = (role: string): string => (/^(?:the|an?|his|her|their|\p{Lu})\b|^\p{Lu}/u.test(role) ? role : `the ${role}`);

export function TakenOne({ projectId, role, id, name }: { projectId: string; role: string; id: string; name: string }) {
  const store = useStore();
  const person = useEntity("character", id);
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  if (!person) return null;
  return (
    <span>
      {name} is {roleWords(role)}
      <BareButton type="button" ref={button} aria-label={`Somebody else is ${roleWords(role)}`} onClick={() => setOpen(true)}>Change</BareButton>
      <CastPicker person={person} projectId={projectId} anchor={button} open={isOpen} onClose={() => setOpen(false)} onPick={(other) => putInPlace(store, projectId, person, other)} />
    </span>
  );
}

/** Nobody waits for him. */
function Done({ projectId, stack, onScenes }: { projectId: string; stack: readonly Card[]; onScenes: () => void }) {
  const store = useStore();
  const making = useCards(() => stack.flatMap(({ id, state }) => (state === "ready" ? [] : [store.get("character", id)?.data.name ?? ""])));
  const waits = useCards(() => scenesOf(store, projectId).filter((scene) => waitedFor(store, scene).length > 0).length);
  if (making.length === 0) return <main className="cards-rest"><h2>Everybody is cast</h2><p>Their scenes are being drawn now.</p></main>;
  return (
    <main className="cards-rest">
      <h2>{list.format(making)} {making.length === 1 ? "is" : "are"} being drawn</h2>
      <p>The card opens by itself when the picture is there.{waits > 0 && ` ${waits === 1 ? "One scene waits" : `${waits} scenes wait`} for it.`}</p>
      <Button look="primary" keys="enter" onClick={onScenes}>Go through the scenes</Button>
    </main>
  );
}
