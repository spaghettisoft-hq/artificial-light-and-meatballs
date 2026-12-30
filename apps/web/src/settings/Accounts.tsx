import { Fragment, useId, useMemo, useState } from "react";
import { canonicalId, canWrite, type ProviderInfo, writtenName } from "../protocol/providers";
import { useStore } from "../store";
import { AskWord } from "../ui/Ask";
import { BareButton, IconButton } from "../ui/Button";
import { Check, X } from "../ui/icons";
import { AccountMark, Connect, Sent, Status, useNow } from "./bits";
import { ACCOUNTS, type Now, seatsOf, usedFor } from "./catalog";
import { choose } from "./change";
import { DRAWERS, MOST_WRITERS } from "./connections";
import { only } from "./Providers";
import { worksOf } from "./sent";
import { costWords, modelWords, nameOf, stateOf } from "./who";

const KINDS = [
  { id: "all", words: "all accounts" },
  { id: "subscription", words: "subscriptions" },
  { id: "free", words: "accounts on this computer" },
  { id: "metered", words: "accounts paid by use" },
  { id: "quoted", words: "accounts priced per request" },
] as const;
const TASKS = [
  { id: "all", words: "any task" },
  { id: "write", words: "scripts" },
  { id: "draw", words: "images" },
  { id: "film", words: "video" },
  { id: "speak", words: "voices" },
] as const;
const ORDERS = [
  { id: "connected", words: "connected first" },
  { id: "name", words: "A to Z" },
] as const;

type Pick<T extends readonly { id: string; words: string }[]> = T[number]["id"];

type AccountsProps = {
  /** Only these, as search or a filter found them. Without it, everybody and the sentence that sorts them. */
  only?: readonly ProviderInfo[];
};

/** Everybody ALM can work with, and what each one needs. One opens where it stands. */
export function Accounts({ only: shown }: AccountsProps) {
  const now = useNow();
  const [kind, setKind] = useState<Pick<typeof KINDS>>("all");
  const [task, setTask] = useState<Pick<typeof TASKS>>("all");
  const [order, setOrder] = useState<Pick<typeof ORDERS>>("connected");
  const [open, setOpen] = useState<string | null>(null);
  const isBare = shown !== undefined;
  const all = shown ?? ACCOUNTS;
  const fits = (info: ProviderInfo) => isBare || ((kind === "all" || info.billing === kind) && (task === "all" || worksOf(info).includes(task)));
  // Somebody who gets connected lights up where they are. They move only when somebody asks for the order again.
  const sorted = useMemo(() => all.filter(fits).toSorted(order === "name" ? (a, b) => nameOf(a.id).localeCompare(nameOf(b.id)) : (a, b) => Number(stateOf(b, now.heard).wasConnected) - Number(stateOf(a, now.heard).wasConnected)), [all, kind, task, order, isBare]);
  return (
    <div className="accounts">
      {!isBare && (
        <div className="accounts-ask ask-words">
          Show <Words label="Which accounts" all={KINDS} value={kind} onChange={setKind} /> for <Words label="Task" all={TASKS} value={task} onChange={setTask} />, <Words label="Order" all={ORDERS} value={order} onChange={setOrder} />.
        </div>
      )}
      {sorted.length === 0 ? (
        <p className="settings-calm">
          No account fits that.{" "}
          <BareButton
            type="button"
            className="link"
            onClick={() => {
              setKind("all");
              setTask("all");
            }}
          >
            Show all accounts
          </BareButton>
        </p>
      ) : (
        <ul className="account-tiles">
          {sorted.map((info) => (
            <Fragment key={info.id}>
              <Tile info={info} isOpen={open === info.id} onOpen={() => setOpen(open === info.id ? null : info.id)} />
              {open === info.id && (
                <li className="account-sheet">
                  <Sheet info={info} onClose={() => setOpen(null)} />
                </li>
              )}
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}

type WordsProps<T extends readonly { id: string; words: string }[]> = { label: string; all: T; value: Pick<T>; onChange: (value: Pick<T>) => void };

/** A word of the sentence that can be another one, as everywhere else in ALM. */
function Words<T extends readonly { id: string; words: string }[]>({ label, all, value, onChange }: WordsProps<T>) {
  const text = all.find(({ id }) => id === value)?.words ?? "";
  return <AskWord text={text} set={value !== all[0]?.id} label={label} items={all.map(({ id, words }) => ({ id, label: words, checked: id === value, onSelect: () => onChange(id as Pick<T>) }))} />;
}

function Tile({ info, isOpen, onOpen }: { info: ProviderInfo; isOpen: boolean; onOpen: () => void }) {
  const now = useNow();
  const state = stateOf(info, now.heard);
  return (
    <li>
      <BareButton type="button" className="account-tile" data-lit={state.wasConnected ? "" : undefined} aria-expanded={isOpen} aria-label={`${nameOf(info.id)}: ${state.words}`} onClick={onOpen}>
        <AccountMark info={info} size={26} state={state} />
        <span>
          <strong>{nameOf(info.id)}</strong>
          <Status state={state} />
        </span>
      </BareButton>
    </li>
  );
}

/** Everything about one account, and what it does in a film. */
function Sheet({ info, onClose }: { info: ProviderInfo; onClose: () => void }) {
  const now = useNow();
  const id = useId();
  const model = modelWords(info, now.heard, worksOf(info)[0] ?? "write");
  return (
    <section className="account-sheet-in" aria-labelledby={id}>
      <div className="account-sheet-title">
        <AccountMark info={info} size={32} />
        <div>
          <h3 id={id}>{nameOf(info.id)}</h3>
          {info.id === "codex" && <span>Signs in through Codex</span>}
        </div>
        <IconButton className="account-sheet-close" label={`Close ${nameOf(info.id)}`} icon={<X />} onClick={onClose} />
      </div>
      <dl>
        <div>
          <dt>Used for</dt>
          <dd>{usedFor(info)}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>{costWords(info)}</dd>
        </div>
        <div>
          <dt>What it is sent</dt>
          <dd>
            <Sent info={info} />
          </dd>
        </div>
        {model && (
          <div>
            <dt>Model</dt>
            <dd>{model}</dd>
          </div>
        )}
      </dl>
      <Jobs info={info} now={now} />
      <Connect info={info} />
    </section>
  );
}

/** What this account does in every film, and the way to give it a job. A writer has to be able to work before it gets one. */
function Jobs({ info, now }: { info: ProviderInfo; now: Now }) {
  const store = useStore();
  const state = stateOf(info, now.heard);
  const seats = seatsOf(now);
  const vendor = writtenName(info.id);
  const writes = seats.some((one) => canonicalId(one) === info.id);
  const name = nameOf(info.id);
  const jobs = [
    canWrite(info) && {
      job: "Writer",
      isOn: writes,
      isOff: writes ? seats.length === 1 : !state.isAble || seats.length >= MOST_WRITERS,
      press: () => choose(store, { writers: writes ? seats.filter((one) => canonicalId(one) !== info.id) : [...seats, vendor] }, writes ? `${name} left the writers’ room.` : `${name} writes in seat ${seats.length + 1}.`),
      says: writes ? `Takes ${name} out of the writers’ room` : `Has ${name} write a draft of every film`,
    },
    canWrite(info) && {
      job: "Editor",
      isOn: seats.length > 0 && now.settings.editor === vendor,
      isOff: now.settings.editor === vendor || !state.isAble,
      press: () => choose(store, { editor: vendor }, `${name} edits the final script.`),
      says: `Has ${name} edit the final script of every film`,
    },
    DRAWERS.includes(info) && {
      job: "Images",
      isOn: now.settings.imagesBy === info.id,
      isOff: now.settings.imagesBy === info.id || !state.isAble,
      press: () => choose(store, { imagesBy: info.id }, `${name} generates the images.`),
      says: `Has ${name} draw the rough cut, and sends it the pictures that go along`,
    },
  ].filter((job) => job !== false);
  if (jobs.length === 0) return null;
  return (
    <div className="jobs" role="group" aria-label={`What ${name} does`}>
      <strong>Use for</strong>
      {jobs.map(({ job, isOn, isOff, press, says }) => (
        <BareButton key={job} type="button" className="job" aria-pressed={isOn} disabled={isOff} onClick={press} {...only(says)}>
          {isOn && <Check />}
          {job}
        </BareButton>
      ))}
      {!state.isAble && <span className="settings-calm">Connect it first.</span>}
    </div>
  );
}
