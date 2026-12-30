import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { PROVIDER } from "../production/models/models";
import { canonicalId, type ProviderInfo, writtenName } from "../protocol/providers";
import type { ToolEntry } from "../protocol/tools";
import { useStore } from "../store";
import { BareButton, Button, IconButton } from "../ui/Button";
import { ChevronDown, Plus, X } from "../ui/icons";
import { AccountMark, Connect, Option, Sent, Status, useNow } from "./bits";
import { actingEditorOf, drawerOf, editorOf, FILMERS, modelsOf, seatsOf } from "./catalog";
import { choose, chooseModel } from "./change";
import { DRAWERS, MOST_WRITERS, WRITERS } from "./connections";
import { Mark } from "./Mark";
import type { Work } from "./sent";
import { only } from "./Providers";
import { ToolNow } from "./Tools";
import { connectWords, KINDS, modelWords, nameOf, payWords, stateOf, vendorLabel } from "./who";
import { COUNTS, listed, weekOf } from "./words";

const WRITER_INFOS: readonly ProviderInfo[] = WRITERS.map(({ info }) => info);

type ChoicesProps = {
  all: readonly ProviderInfo[];
  /** What they are chosen for. It says what they are sent. */
  work: Work;
  /** The name of the radio group. */
  group: string;
  chosen?: string | undefined;
  /** Without it, nobody can be picked here, only connected. */
  onPick?: ((info: ProviderInfo) => void) | undefined;
  /** What a pick does, for the director's own finger. */
  says?: ((info: ProviderInfo) => string) | undefined;
  /** Shown first, whatever their standing. */
  first?: string | undefined;
};

/**
 * The accounts that can do one job: first those that are connected, then by how they are paid. One that isn't connected
 * yet is connected right here, and gets the job once it can work. The groups are made once, so nothing moves under the
 * pointer while somebody connects.
 */
export function Choices({ all, work, group, chosen, onPick, says, first }: ChoicesProps) {
  const now = useNow();
  const [order] = useState(() => {
    const isIn = (info: ProviderInfo) => info.id === first || info.id === chosen || stateOf(info, now.heard).wasConnected;
    const connected = all.filter(isIn).toSorted((a, b) => Number(b.id === first) - Number(a.id === first));
    return [
      { id: "connected", title: "Connected", isFolded: false, infos: connected },
      ...KINDS.map((kind) => ({ ...kind, infos: all.filter((info) => !isIn(info) && info.billing === kind.id) })),
    ].filter(({ infos }) => infos.length > 0);
  });
  const [isOpen, setOpen] = useState(false);
  const folded = isOpen ? [] : order.filter(({ isFolded }) => isFolded);
  return (
    <div className="choices">
      {order
        .filter((each) => !folded.includes(each))
        .map(({ id, title, infos }) => (
          <section key={id} aria-label={title}>
            <h3>{title}</h3>
            <ul className="options" role={onPick ? "radiogroup" : undefined} aria-label={onPick ? title : undefined}>
              {infos.map((info, index) => (
                <Choice key={info.id} info={info} work={work} group={group} isChosen={info.id === chosen} isFirst={index === 0 && id === order[0]?.id && chosen === undefined} onPick={onPick} says={says} />
              ))}
            </ul>
          </section>
        ))}
      {folded.length > 0 && (
        <BareButton type="button" className="choices-more" onClick={() => setOpen(true)}>
          <span className="choices-stack" aria-hidden="true">
            {folded.flatMap(({ infos }) => infos).map((info) => (
              <AccountMark key={info.id} info={info} size={16} />
            ))}
          </span>
          More options
          <ChevronDown />
        </BareButton>
      )}
    </div>
  );
}

type ChoiceProps = Omit<ChoicesProps, "all" | "chosen" | "first"> & { info: ProviderInfo; isChosen: boolean; isFirst: boolean };

function Choice({ info, work, group, isChosen, isFirst, onPick, says }: ChoiceProps) {
  const now = useNow();
  const state = stateOf(info, now.heard);
  const [isConnecting, setConnecting] = useState(false);
  const ready = useCallback(() => {
    setConnecting(false);
    onPick?.(info);
  }, [info, onPick]);
  const model = modelWords(info, now.heard, work);
  const about = [payWords(info), model].filter(Boolean).join(" · ");
  const right = state.isAble ? (
    <Status state={state} />
  ) : (
    <>
      {state.wasConnected && <Status state={state} />}
      <Button look={isConnecting ? "quiet" : "plain"} aria-expanded={isConnecting} aria-label={`${isConnecting ? "Close" : connectWords(info, state)}: ${nameOf(info.id)}`} onClick={() => setConnecting(!isConnecting)}>
        {isConnecting ? "Close" : connectWords(info, state)}
      </Button>
    </>
  );
  return (
    <Option
      pick={onPick && { type: "radio", group, checked: isChosen, disabled: !state.isAble && !isChosen, onPick: () => onPick(info), says: says?.(info), isFirst }}
      mark={<AccountMark info={info} state={state} />}
      title={nameOf(info.id)}
      about={about}
      sent={<Sent info={info} works={[work]} />}
      right={right}
      isDim={!state.isAble}
    >
      {isConnecting && (
        <div className="option-more">
          <Connect info={info} {...(onPick && { onReady: ready })} />
        </div>
      )}
    </Option>
  );
}

/** One to three writers, each in a seat of their own. An empty seat is where somebody is added, or signed in to. */
export function WritersRoom() {
  const store = useStore();
  const now = useNow();
  const seats = seatsOf(now);
  const [open, setOpen] = useState<number | null>(seats.length === 0 ? 0 : null);
  const put = (at: number, info: ProviderInfo) => {
    const vendor = writtenName(info.id);
    const next = [...seats];
    if (at < next.length) next[at] = vendor;
    else next.push(vendor);
    choose(store, { writers: [...new Set(next)].slice(0, MOST_WRITERS) }, `${nameOf(info.id)} writes in seat ${Math.min(at, seats.length) + 1}.`);
    setOpen(null);
  };
  const leave = (vendor: string) => {
    choose(store, { writers: seats.filter((each) => each !== vendor) }, `${vendorLabel(vendor)} left the writers’ room.`);
    setOpen(null);
  };
  const count = seats.length;
  const at = open === null ? null : Math.min(open, count);
  const inSeat = at === null ? undefined : seats[at];
  return (
    <div className="pick-body">
      <p className="settings-calm">Each writer drafts a script of their own. One is enough to start, and two or three give you more to choose from.</p>
      <ol className="seats">
        {[0, 1, 2].map((index) => (
          <Seat key={index} index={index} vendor={seats[index]} isOpen={at === index} isNext={index === count} onOpen={() => setOpen(open === index ? null : index)} onLeave={count > 1 ? leave : undefined} />
        ))}
      </ol>
      <p className="seats-count" role="status">
        {count === MOST_WRITERS ? "All three seats are filled." : count === 0 ? "No seat is filled yet. Add one writer to start." : `${count} of 3 seats filled. You can start with ${count === 1 ? "just one" : "two"}.`}
      </p>
      {at !== null && (
        <div className="seat-choose" key={at}>
          <h3>{inSeat ? `Change seat ${at + 1}` : `Choose a writer for seat ${at + 1}`}</h3>
          <Choices
            all={WRITER_INFOS.filter(({ id }) => id === canonicalId(inSeat ?? "") || !seats.some((vendor) => canonicalId(vendor) === id))}
            work="write"
            group="seat"
            chosen={inSeat === undefined ? undefined : canonicalId(inSeat)}
            onPick={(info) => put(at, info)}
            says={(info) => `Has ${nameOf(info.id)} write a draft of every film, and sends them its ideas and scripts`}
          />
        </div>
      )}
    </div>
  );
}

type SeatProps = { index: number; vendor: string | undefined; isOpen: boolean; isNext: boolean; onOpen: () => void; onLeave: ((vendor: string) => void) | undefined };

function Seat({ index, vendor, isOpen, isNext, onOpen, onLeave }: SeatProps) {
  const now = useNow();
  const info = vendor === undefined ? undefined : WRITER_INFOS.find(({ id }) => id === canonicalId(vendor));
  const state = info && stateOf(info, now.heard);
  const name = vendor === undefined ? undefined : vendorLabel(vendor);
  return (
    <li className="seat" data-taken={vendor ? "" : undefined} data-open={isOpen ? "" : undefined} data-next={isNext ? "" : undefined}>
      <BareButton type="button" className="seat-main" {...(index === 0 && { "data-autofocus": "" })} aria-expanded={isOpen} aria-label={name ? `Seat ${index + 1}: ${name}. Change` : `Seat ${index + 1}: empty. Add a writer`} onClick={onOpen}>
        <span className="seat-n">
          Seat {index + 1}
          {!vendor && <em>{index === 0 ? "Needed" : "Optional"}</em>}
        </span>
        {vendor && name ? (
          <>
            <Mark id={canonicalId(vendor)} name={name} size={28} isDim={state ? !state.isAble : false} />
            <strong>{name}</strong>
            {state && <Status state={state} />}
          </>
        ) : (
          <>
            <span className="seat-plus" aria-hidden="true">
              <Plus />
            </span>
            <strong>Add a writer</strong>
          </>
        )}
      </BareButton>
      {vendor && onLeave && (
        <IconButton className="seat-leave" label={`Take ${name} out of the writers’ room`} icon={<X />} onClick={() => onLeave(vendor)} {...only(`Takes ${name} out of the writers’ room`)} />
      )}
    </li>
  );
}

export function EditorPicker() {
  const store = useStore();
  const now = useNow();
  const editor = editorOf(now);
  const acting = actingEditorOf(now);
  const group = useId();
  return (
    <div className="pick-body">
      <p className="settings-calm">Combines the best parts of each draft into one script.</p>
      {!editor && acting && (
        <p className="settings-status" data-tone="attention">
          {vendorLabel(now.settings.editor)} is chosen and isn’t connected, so {vendorLabel(acting)} edits for now.
        </p>
      )}
      <Choices
        all={WRITER_INFOS}
        work="write"
        group={group}
        chosen={editor === undefined ? undefined : canonicalId(editor)}
        onPick={(info) => choose(store, { editor: writtenName(info.id) }, `${nameOf(info.id)} edits the final script.`)}
        says={(info) => `Has ${nameOf(info.id)} edit the final script of every film, and sends them every draft`}
      />
    </div>
  );
}

export function ImagesPicker() {
  const store = useStore();
  const now = useNow();
  const drawer = drawerOf(now);
  const group = useId();
  return (
    <div className="pick-body">
      <p className="settings-calm">Generates an image for each scene in the rough cut. Only subscriptions draw, so it costs nothing extra.</p>
      <Choices
        all={DRAWERS}
        work="draw"
        group={group}
        chosen={drawer}
        onPick={(info) => choose(store, { imagesBy: info.id }, `${nameOf(info.id)} generates the images.`)}
        says={(info) => `Has ${nameOf(info.id)} draw the rough cut, and sends it the pictures that go along`}
      />
      <AtOnce drawer={drawer} />
    </div>
  );
}

/** How many images are drawn at once, for all films together, and what is left of the week. */
function AtOnce({ drawer }: { drawer: string | undefined }) {
  const store = useStore();
  const now = useNow();
  const { drawingsAtOnce } = now.settings;
  const group = useId();
  const name = drawer ? nameOf(drawer) : "your subscription";
  const week = drawer ? weekOf(now.allowances[drawer]) : undefined;
  return (
    <div className="at-once">
      <h3 id={`${group}title`}>Images at a time</h3>
      <p className="settings-calm">More is faster, and uses the weekly allowance of {name} sooner.</p>
      <div className="counts" role="radiogroup" aria-labelledby={`${group}title`}>
        {COUNTS.map((word, index) => (
          <label key={word} className="count" data-on={index + 1 === drawingsAtOnce ? "" : undefined}>
            <input type="radio" name={group} aria-label={`${word} at a time`} checked={index + 1 === drawingsAtOnce} onChange={() => choose(store, { drawingsAtOnce: index + 1 }, `${word} image${index > 0 ? "s" : ""} at a time.`)} />
            <span className="count-frames" aria-hidden="true">
              {COUNTS.slice(0, index + 1).map((each) => (
                <i key={each} />
              ))}
            </span>
            <span aria-hidden="true">{word}</span>
          </label>
        ))}
      </div>
      <Board atOnce={drawingsAtOnce} />
      {week && drawer && (
        <div className="week" data-wait={week.left <= week.floor ? "" : undefined}>
          <div className="week-head">
            <Mark id={drawer} name={name} size={16} />
            <strong>{week.left > 0 ? `${week.left}% of the weekly ${name} allowance is left` : `The weekly ${name} allowance is used up`}</strong>
            {week.startsOver && <span>Starts over {week.startsOver}</span>}
          </div>
          <div className="week-bar" style={{ "--left": `${week.left}%`, "--floor": `${week.floor}%` }} aria-hidden="true" />
          <p>
            Images wait at {week.floor}%, so the rest stays for your other work.
            {week.left <= week.floor && week.startsOver ? ` They go on by themselves ${week.startsOver}.` : ""}
          </p>
        </div>
      )}
    </div>
  );
}

const SCENES = 18;

/** A storyboard of 18 scenes filling in, as many at a time as are drawn at once. Still, with reduced motion. */
function Board({ atOnce }: { atOnce: number }) {
  const rounds = Math.ceil(SCENES / atOnce);
  const [round, setRound] = useState(rounds);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    setRound(0);
    // Each round lands, and the full board stays a moment before it starts again.
    const timer = window.setInterval(() => setRound((was) => (was >= rounds + 2 ? 0 : was + 1)), 600);
    return () => window.clearInterval(timer);
  }, [rounds]);
  return (
    <figure className="board-example">
      <div className="board-frames" aria-hidden="true">
        {Array.from({ length: SCENES }, (_, index) => (
          <span key={index} data-on={Math.floor(index / atOnce) < round ? "" : undefined}>
            <svg viewBox="0 0 32 18">
              <path d={SKETCHES[index % SKETCHES.length]} />
            </svg>
          </span>
        ))}
      </div>
      <figcaption>
        For example, 18 scenes, {COUNTS[atOnce - 1]?.toLowerCase()} at a time: {rounds} rounds.
      </figcaption>
    </figure>
  );
}

/** Rough line drawings, as a storyboard's first pass looks. */
const SKETCHES = [
  "M3 15h26M9 15V9h6v6M19 15V6l5 3v6",
  "M4 14c4-6 8-6 12 0s8 6 12 0M16 4a2 2 0 1 0 0 .1",
  "M6 15l5-8 4 5 3-3 8 6M24 5a2 2 0 1 0 0 .1",
  "M10 15V8a6 6 0 0 1 12 0v7M4 15h24",
  "M5 9h10v6H5zM15 11l7-3v8l-7-3",
  "M8 15c0-4 3-6 8-6s8 2 8 6M16 7a3 3 0 1 0 0 .1",
];

/** The models of one kind on the studio's computer, and Off. */
function ModelChoices({ kind, off, said }: { kind: "tts" | "stt"; off: { title: string; about: string }; said: (name: string) => string }) {
  const store = useStore();
  const { tools } = useNow();
  const group = useId();
  if (!tools) return <p className="settings-calm">This studio has nothing to choose from yet.</p>;
  const { models, chosen, isNone } = modelsOf(tools, kind);
  const pick = (entry: ToolEntry) => chooseModel(store, { [kind]: entry.recommended ? "recommended" : entry.id }, said(entry.name));
  return (
    <ul className="options" role="radiogroup" aria-label={kind === "tts" ? "Voices" : "Dictation"}>
      {models.map((entry) => (
        <Option
          key={entry.id}
          pick={{ type: "radio", group, checked: chosen?.id === entry.id, onPick: () => pick(entry), says: `Chooses ${entry.name} for ${kind === "tts" ? "rough voices" : "dictation"}` }}
          mark={<Mark id={entry.id} name={entry.name} isDim={!entry.installed} />}
          title={entry.name}
          tag={entry.recommended ? "Recommended" : entry.custom ? "Added by you" : undefined}
          about={`${entry.description}${entry.outputRights && entry.outputRights !== "cleared" ? " Not for a public film." : ""}`}
          right={<ToolNow entry={entry} />}
          isDim={!entry.installed}
        />
      ))}
      <Option
        pick={{ type: "radio", group, checked: isNone, onPick: () => chooseModel(store, { [kind]: "none" }, said("nothing")), says: `Chooses no local model for ${kind === "tts" ? "rough voices" : "dictation"}` }}
        mark={<X />}
        title={off.title}
        about={off.about}
      />
    </ul>
  );
}

export function VoicesPicker() {
  return (
    <div className="pick-body">
      <p className="settings-calm">Reads your script aloud in the rough cut. These voices are free and run on this computer, so nothing you write leaves it for them.</p>
      <ModelChoices kind="tts" off={{ title: "Off", about: "Rough cuts play without voices." }} said={(name) => (name === "nothing" ? "Rough cuts play without voices." : `${name} reads the rough cut.`)} />
    </div>
  );
}

export function DictationPicker() {
  return (
    <div className="pick-body">
      <p className="settings-calm">Turns what you say into text, on this computer. What you say never leaves it.</p>
      <ModelChoices kind="stt" off={{ title: "Off", about: "You type, because nothing here writes down what you say." }} said={(name) => (name === "nothing" ? "Dictation is off." : `${name} writes down what you say.`)} />
    </div>
  );
}

/** Nothing is chosen for it yet. Each shot goes to the first one, and connecting is all there is to do here. */
export function VideoPicker() {
  return (
    <div className="pick-body">
      <p className="settings-calm">Turns approved scenes into the final video. You approve the price first.</p>
      <Choices all={FILMERS} work="film" group="video" first={PROVIDER} />
      <p className="settings-calm">
        Every shot goes to {nameOf(PROVIDER)}
        {FILMERS.length > 1 ? `, unless you choose ${listed(FILMERS.filter(({ id }) => id !== PROVIDER).map(({ id }) => nameOf(id)))} for it in Production` : ""}.
      </p>
    </div>
  );
}

/** The picker for one choice in the paragraph, or in a row that search found. */
export const PICKERS: Readonly<Record<string, { title: string; body: () => ReactNode }>> = {
  writers: { title: "Writers’ room", body: () => <WritersRoom /> },
  editor: { title: "Editor", body: () => <EditorPicker /> },
  images: { title: "Images", body: () => <ImagesPicker /> },
  voices: { title: "Voices", body: () => <VoicesPicker /> },
  video: { title: "Final video", body: () => <VideoPicker /> },
};
