import "../casting/casting.css";
import { type ReactNode, useCallback, useId, useRef, useState } from "react";
import { faceOf } from "../casting/CastPicker";
import { undecided } from "../casting/people";
import { Picker } from "../library/Picker";
import type { DataOf } from "../protocol";
import { moveTo, pageHref } from "../shell/router";
import { same, useEntity, useIncoming, useSelect, useStore } from "../store";
import { scenesOf } from "../story/read";
import { IconButton, MenuButton, type MenuItem, MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { Ellipsis, Plus } from "../ui/icons";
import { is } from "../ui/is";
import { addPicture, bibleOf, bringIn, castOpen, givePlace, isPlaceUsed, placeFace, recast, replacePlace, takesPicture } from "./cast-sets";

/** What the library was opened for, and what a choice does. */
type Asking = { kind: "character" | "set"; label: string; category?: DataOf<"set">["category"]; onPick: (id: string) => void };
type Ask = (asking: Asking, beside: HTMLElement | null) => void;

/**
 * Who and what this film is made with, in one row over its scenes. Each leads to their page, and somebody or some
 * place from the library, or a picture of their own, is one press away.
 */
export function CastSetsHeader({ projectId }: { projectId: string }) {
  const store = useStore();
  const title = useId();
  const { people, places, open, bare } = useSelect((each) => bibleOf(each, projectId), same);
  const isFilm = useSelect((each) => each.get("project", projectId)?.data.type === "commercial");
  const [asking, setAsking] = useState<Asking>();
  const [isOpen, setOpen] = useState(false);
  const anchor = useRef<HTMLElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const ask = useCallback<Ask>((next, beside) => {
    anchor.current = beside;
    setAsking(next);
    setOpen(true);
  }, []);
  // A talk without anybody in it needs neither.
  if (!isFilm && people.length + places.length + open.length === 0) return null;
  return (
    <section className="cast-sets" aria-labelledby={title}>
      <h2 id={title}>Cast &amp; Sets</h2>
      <ul>
        {people.map((id) => <PersonHere key={id} id={id} projectId={projectId} ask={ask} />)}
        {open.map((name) => (
          <li key={`open ${name}`}>
            <BareButton type="button" className="cast-sets-one" aria-label={`Choose who plays ${name}`} onClick={(event) => ask({ kind: "character", label: `Who plays ${name}`, onPick: (id) => castOpen(store, projectId, name, id) }, event.currentTarget)}>
              <Face src={null} name={name} />
              <span>{name}<small>Nobody yet</small></span>
            </BareButton>
          </li>
        ))}
        <li>
          <IconButton label="Somebody from your cast" icon={<Plus />} onClick={(event) => ask({ kind: "character", label: "Bring somebody into this film", onPick: (id) => bringIn(store, projectId, id) }, event.currentTarget)} />
        </li>
        {places.map((id) => <PlaceHere key={id} id={id} projectId={projectId} ask={ask} />)}
        {bare.length > 0 && <Bare projectId={projectId} sceneIds={bare} ask={ask} />}
      </ul>
      <Picker
        open={isOpen}
        onClose={close}
        anchor={anchor}
        label={asking?.label ?? "Your library"}
        key={asking?.kind}
        kinds={[asking?.kind ?? "character"]}
        {...(asking?.category && { category: asking.category })}
        projectId={projectId}
        onPick={({ ids: [id] }) => {
          close();
          if (id) asking?.onPick(id);
        }}
      />
    </section>
  );
}

type OneProps = { id: string; projectId: string; ask: Ask };

function PersonHere({ id, projectId, ask }: OneProps) {
  const store = useStore();
  const person = useEntity("character", id);
  const face = useSelect((each) => person && faceOf(each, person));
  const isNew = useSelect((each) => undecided(each, projectId).some((one) => one.id === id));
  if (!person) return null;
  const { name, likeness } = person.data;
  return (
    <One
      kind="character"
      id={id}
      projectId={projectId}
      name={name}
      face={face}
      word={likeness === "blocked" ? "Do not use" : isNew ? "New" : undefined}
      // Somebody new is decided about on their card, next to the scenes that wait for them.
      {...(isNew && { onOpen: () => moveTo({ view: "casting", card: id }) })}
      swap={{ label: "Somebody you have instead", onSelect: (beside) => ask({ kind: "character", label: `Who plays ${name}`, onPick: (other) => recast(store, projectId, person, other) }, beside) }}
      mayAdd={takesPicture(person)}
    />
  );
}

function PlaceHere({ id, projectId, ask }: OneProps) {
  const store = useStore();
  const place = useEntity("set", id);
  const face = useSelect((each) => place && placeFace(each, place));
  const isUsed = useSelect((each) => isPlaceUsed(each, projectId, id));
  if (!place) return null;
  const { name, category } = place.data;
  return (
    <One
      kind="set"
      id={id}
      projectId={projectId}
      name={name}
      face={face}
      word={undefined}
      {...(isUsed && { swap: { label: "A set you have instead", onSelect: (beside) => ask({ kind: "set", category, label: `Instead of ${name || "this set"}`, onPick: (other) => replacePlace(store, projectId, place, other) }, beside) } })}
      mayAdd
    />
  );
}

type OneHere = {
  kind: "character" | "set";
  id: string;
  projectId: string;
  name: string;
  face: string | null | undefined;
  /** What there is to know about them. */
  word: string | undefined;
  /** Something else than their page. */
  onOpen?: () => void;
  swap?: { label: string; onSelect: (beside: HTMLElement | null) => void };
  mayAdd: boolean;
};

/** One of them. The picture and the name lead to their page, and the rest is in a menu beside it. */
function One({ kind, id, projectId, name: given, face, word, onOpen, swap, mayAdd }: OneHere) {
  const store = useStore();
  const box = useRef<HTMLLIElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const coming = useIncoming().find(({ goal }) => goal.to === "entity" && goal.id === id);
  const name = given || "Unnamed";
  const href = pageHref(kind === "character" ? "cast" : "sets", id);
  const news = coming ? "Adding" : word;
  const shown = (
    <>
      <Face src={coming?.picture || face} name={name} />
      <span>{name}{news && <small>{news}</small>}</span>
    </>
  );
  const items: MenuItem[] = [
    ...(swap ? [{ id: "swap", label: swap.label, onSelect: () => swap.onSelect(box.current) }] : []),
    ...(mayAdd ? [{ id: "picture", label: "Add a picture of your own", onSelect: () => file.current?.click() }] : []),
  ];
  return (
    <li ref={box} data-kind={kind} {...is(kind, id)}>
      {onOpen ? <BareButton type="button" className="cast-sets-one" aria-label={`Meet ${name}`} onClick={onOpen}>{shown}</BareButton> : <a className="cast-sets-one" href={href}>{shown}</a>}
      {items.length > 0 && <MenuButton label={`Change ${name}`} icon={<Ellipsis />} items={items} />}
      {mayAdd && (
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          aria-label={`Picture of ${name}`}
          onChange={({ currentTarget }) => {
            const [picture] = currentTarget.files ?? [];
            // The same file again is another choice.
            currentTarget.value = "";
            if (picture) addPicture(store, projectId, { kind, id }, picture);
          }}
        />
      )}
    </li>
  );
}

function Face({ src, name }: { src: string | null | undefined; name: string }): ReactNode {
  return <span className="cast-sets-face">{src ? <img src={src} alt="" draggable={false} /> : <b aria-hidden="true">{name.slice(0, 1)}</b>}</span>;
}

/** The scenes that are nowhere yet: one of them, or all at once. */
function Bare({ projectId, sceneIds, ask }: { projectId: string; sceneIds: readonly string[]; ask: Ask }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const names = useSelect((each) => scenesOf(each, projectId).flatMap(({ id, data }, index) => (sceneIds.includes(id) ? [{ id, label: `Scene ${index + 1}${data.title ? `, ${data.title}` : ""}` }] : [])), same);
  const choose = (label: string, ids: readonly string[]) => () => ask({ kind: "set", category: "location", label, onPick: (setId) => givePlace(store, ids, setId) }, button.current);
  const count = sceneIds.length === 1 ? "1 scene" : `${sceneIds.length} scenes`;
  return (
    <li>
      <BareButton ref={button} type="button" className="cast-sets-one" aria-haspopup="menu" aria-expanded={isOpen} aria-label={`Choose a set for ${count}`} onClick={() => setOpen((was) => !was)}>
        <span className="cast-sets-face"><Plus /></span>
        <span>{count}<small>No set yet</small></span>
      </BareButton>
      <MenuList
        open={isOpen}
        onClose={useCallback(() => setOpen(false), [])}
        anchor={button}
        label="Scenes without a set"
        items={[
          ...(names.length > 1 ? [{ id: "all", label: `One set for all ${names.length}`, onSelect: choose("Where they are", sceneIds) }] : []),
          ...names.map(({ id, label }, index) => ({ id, label, divide: index === 0 && names.length > 1, onSelect: choose(`Where ${label} is`, [id]) })),
        ]}
      />
    </li>
  );
}
