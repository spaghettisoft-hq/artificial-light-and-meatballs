import "./settings.css";
import { type ComponentType, useEffect, useId, useMemo, useRef, useState } from "react";
import { Mascot } from "../art/Splicey";
import { continueSetup, isUnfinished } from "../onboarding/setup";
import { go, pageHref, usePlace } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { isTouch } from "../shell/touch";
import { useSpliceyOn } from "../splicey/switch";
import { useSelect, useStore } from "../store";
import { useTheme } from "../theme/theme";
import { BareButton, Button, IconButton } from "../ui/Button";
import { ArrowRight, Clapperboard, Mic, MonitorCog, Search, Undo2, UsersRound, X } from "../ui/icons";
import { isTyping } from "../ui/keys";
import { Accounts } from "./Accounts";
import { NowContext, useNow } from "./bits";
import { ACCOUNTS, FILTERS, type FilterId, type Item, type Now, search, SECTIONS, type SectionId, shownItems } from "./catalog";
import { Film } from "./Film";
import { SettingRow } from "./Rows";
import { canUndo, undo, useSaid } from "./undo";

const ICONS: Readonly<Record<SectionId, ComponentType>> = { film: Clapperboard, voice: Mic, accounts: UsersRound, app: MonitorCog };
const ABOUT: Readonly<Partial<Record<SectionId, string>>> = {
  film: "Choose the AI tools for new films. Films in progress keep their current tools.",
  accounts: "Connect the services ALM can use.",
};
/** What somebody might look for, when nothing was found. */
const TRIES = ["faster images", "private", "talk key", "money", "updates"];

const sectionIn = (place: ReturnType<typeof usePlace>): SectionId => {
  const item = place.kind === "page" && place.page === "settings" ? place.item : undefined;
  return SECTIONS.find(({ id }) => id === item)?.id ?? "film";
};

/** Everything the page goes by, from what the store has already. Nobody new is asked. */
function useNowOfStore(): Now {
  const settings = useSelect((store) => store.settings.now);
  const models = useSelect((store) => store.settings.models);
  const allowances = useSelect((store) => store.settings.allowances);
  const connections = useSelect((store) => store.providers.now);
  const tools = useSelect((store) => store.tools.now);
  const theme = useTheme();
  const isSpliceyOn = useSpliceyOn();
  return useMemo(() => ({ settings, heard: { connections, models }, allowances, tools, theme, isSpliceyOn, hasKeys: !isTouch() }), [settings, connections, models, allowances, tools, theme, isSpliceyOn]);
}

/** How the studio works, set once for every film. Each part of it is its own page. */
export default function Settings() {
  const store = useStore();
  const place = usePlace();
  const now = useNowOfStore();
  const scroll = useKeptScroll("settings");
  const [section, setSection] = useState<SectionId>(() => sectionIn(place));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterId | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => store.providers.watch(), [store]);
  // What this device kept shows at once. The studio may know more, such as who signed in since.
  useEffect(() => void store.settings.load(), [store]);
  // The address says which part, so back and a reload go to it.
  const fromAddress = sectionIn(place);
  useEffect(() => setSection(fromAddress), [fromAddress]);
  useKeys(field);

  const items = shownItems(now);
  const typed = query.trim();
  const found = typed ? search(items, typed, now) : filter ? items.filter((item) => FILTERS.find(({ id }) => id === filter)?.has(item, now)) : null;
  const rows = found?.filter(({ section: where }) => where !== "accounts") ?? [];
  const only = rows.length === 1 && found?.length === 1 ? rows[0]?.id : undefined;
  // One thing found is the thing they were looking for. Anything else found starts closed.
  useEffect(() => setOpenRow(only ?? null), [only, typed]);

  const show = (id: SectionId) => {
    setQuery("");
    setFilter(null);
    setOpenRow(null);
    setSection(id);
    if (place.kind === "page" && place.page === "settings") go(pageHref("settings", id === "film" ? undefined : id));
  };
  const title = typed ? "Search results" : filter ? (FILTERS.find(({ id }) => id === filter)?.title ?? "") : (SECTIONS.find(({ id }) => id === section)?.title ?? "");
  const about = found ? undefined : ABOUT[section];
  return (
    <NowContext value={now}>
      <div className="page settings" ref={scroll}>
        <div className="settings-wrap">
          <nav className="settings-menu" aria-label="Settings">
            <h1>Settings</h1>
            <SearchField field={field} query={query} onQuery={setQuery} />
            <ul className="menu-sections">
              {SECTIONS.map(({ id, title: name }) => {
                const Icon = ICONS[id];
                const isHere = !found && section === id;
                const needs = items.some((item) => item.section === id && item.trouble(now) !== undefined);
                return (
                  <li key={id}>
                    <BareButton type="button" aria-current={isHere ? "page" : undefined} onClick={() => show(id)}>
                      <Icon />
                      {name}
                      {needs && <span className="menu-dot" role="img" aria-label="Needs attention" />}
                    </BareButton>
                  </li>
                );
              })}
            </ul>
            <h2 className="menu-title">Filters</h2>
            <ul className="menu-filters">
              {FILTERS.map(({ id, title: name, has }) => {
                const count = items.filter((item) => has(item, now)).length;
                const isOn = filter === id && !typed;
                return (
                  <li key={id}>
                    <BareButton type="button" aria-pressed={isOn} disabled={count === 0 && !isOn} onClick={() => { setQuery(""); setOpenRow(null); setFilter(isOn ? null : id); }}>
                      {name}
                      <span className="data">{count}</span>
                    </BareButton>
                  </li>
                );
              })}
            </ul>
          </nav>
          <section className="settings-pane" aria-labelledby="settings-title">
            <header className="pane-head">
              <h2 id="settings-title">{title}</h2>
              {about && <p>{about}</p>}
            </header>
            {found ? <Found found={found} query={typed} openRow={openRow} onOpen={setOpenRow} onTry={setQuery} /> : <Section id={section} openRow={openRow} onOpen={setOpenRow} />}
          </section>
        </div>
        <Said />
      </div>
    </NowContext>
  );
}

type SearchProps = { field: React.RefObject<HTMLInputElement | null>; query: string; onQuery: (query: string) => void };

function SearchField({ field, query, onQuery }: SearchProps) {
  return (
    <div className="settings-search" role="search">
      <Search aria-hidden="true" />
      <input
        ref={field}
        type="search"
        aria-label="Search settings"
        placeholder="Search"
        value={query}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            onQuery("");
          }
        }}
      />
      {query ? <IconButton label="Clear the search" icon={<X />} onClick={() => { onQuery(""); field.current?.focus(); }} /> : <kbd aria-hidden="true">/</kbd>}
    </div>
  );
}

type SectionProps = { id: SectionId; openRow: string | null; onOpen: (id: string | null) => void };

function Section({ id, openRow, onOpen }: SectionProps) {
  const store = useStore();
  const now = useNow();
  if (id === "film") {
    return (
      <>
        {isUnfinished(now.settings.onboarding) && (
          <div className="setup">
            <p>
              <strong>Finish setting up ALM.</strong> Your first film is saved, as you left it.
            </p>
            <Button onClick={() => continueSetup(store)} icon={null}>
              Continue setup
              <ArrowRight />
            </Button>
          </div>
        )}
        <Film />
      </>
    );
  }
  if (id === "accounts") return <Accounts />;
  return <Rows items={shownItems(now).filter(({ section }) => section === id)} openRow={openRow} onOpen={onOpen} />;
}

function Rows({ items, openRow, onOpen }: { items: readonly Item[]; openRow: string | null; onOpen: (id: string | null) => void }) {
  return (
    <div className="rows">
      {items.map((item) => (
        <SettingRow key={item.id} item={item} isOpen={openRow === item.id} onOpen={() => onOpen(openRow === item.id ? null : item.id)} />
      ))}
    </div>
  );
}

type FoundProps = { found: readonly Item[]; query: string; openRow: string | null; onOpen: (id: string | null) => void; onTry: (query: string) => void };

/** What search or a filter found, by the part of Settings it is in. */
function Found({ found, query, openRow, onOpen, onTry }: FoundProps) {
  if (found.length === 0) {
    return (
      <div className="nothing">
        <Mascot mood="lost" size={84} />
        <p>
          <strong>{query ? `Nothing found for “${query}”.` : "Nothing here."}</strong>
          {query && " Try other words, such as:"}
        </p>
        {query && (
          <ul className="tries">
            {TRIES.map((each) => (
              <li key={each}>
                <BareButton type="button" onClick={() => onTry(each)}>
                  {each}
                </BareButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <>
      {SECTIONS.map(({ id, title }) => {
        const here = found.filter(({ section }) => section === id);
        if (here.length === 0) return null;
        return (
          <section key={id} className="found" aria-label={title}>
            <h3>{title}</h3>
            {id === "accounts" ? <Accounts only={ACCOUNTS.filter((info) => here.some((item) => item.id === info.id))} /> : <Rows items={here} openRow={openRow} onOpen={onOpen} />}
          </section>
        );
      })}
    </>
  );
}

/** What a change did, and the way back, for a few seconds at the bottom. */
function Said() {
  const said = useSaid();
  const [shown, setShown] = useState<number | null>(null);
  const id = useId();
  useEffect(() => {
    if (!said) return undefined;
    setShown(said.id);
    const timer = window.setTimeout(() => setShown(null), 6000);
    return () => window.clearTimeout(timer);
  }, [said]);
  const isShown = said !== null && shown === said.id;
  return (
    <div className="settings-said" role="status" id={id} data-shown={isShown ? "" : undefined}>
      {isShown && (
        <>
          <span>{said.words}</span>
          {said.canUndo && (
            <Button look="quiet" icon={<Undo2 />} keys="mod+z" onClick={() => undo()}>
              Undo
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** "/" goes to the search, and Cmd+Z or Ctrl+Z takes the last choice back when no field has the caret. */
function useKeys(field: React.RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (event.key === "/" && !isTyping(target) && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        field.current?.focus();
        field.current?.select();
        return;
      }
      const isMod = event.metaKey || event.ctrlKey;
      if (isMod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z" && !isTyping(target) && !isTyping(document.activeElement) && canUndo()) {
        // Before the app's own undo, which knows nothing of settings.
        event.preventDefault();
        event.stopPropagation();
        undo();
      }
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [field]);
}
