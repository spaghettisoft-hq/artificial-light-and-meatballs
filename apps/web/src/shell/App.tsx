import { Suspense, useEffect, useMemo, useState } from "react";
import { Launch } from "../art";
import { ProjectScreen } from "../project/ProjectScreen";
import { askCrew } from "../crew/ask";
import { setTalkKey } from "../memo";
import { useFirstRun } from "../onboarding/first-run";
import { useEntity, useSelect, useStore } from "../store";
import { setTheme, themes } from "../theme/theme";
import { Splicey } from "../splicey";
import { TooltipHost } from "../ui";
import { Boundary } from "./Boundary";
import { CaptureSheet } from "./CaptureSheet";
import { type Command, useCommands } from "./commands";
import { CrewPanel } from "./CrewPanel";
import { KeySheet } from "./KeySheet";
import { LostWords } from "./LostWords";
import { Palette } from "./Palette";
import { Rail } from "./Rail";
import { RecoveryNotice } from "./RecoveryNotice";
import { crew, isWelcome, lazily, pages, welcome } from "./rooms";
import { go, here, type Place, usePlace } from "./router";
import { StatusLine } from "./StatusLine";
import { Unplugged, useUnplugged } from "./Unplugged";
import { undoCommands } from "./undo";

type Open = "palette" | "keys" | "capture" | null;

export function App() {
  const place = usePlace();
  useFirstRun();
  useTitle(place);
  const talkKey = useSelect((each) => each.settings.now.talkKey);
  useEffect(() => setTalkKey(talkKey), [talkKey]);
  return (
    <>
      {isWelcome(place) ? <FirstRun /> : <Studio place={place} />}
      <Launch />
    </>
  );
}

/** The first steps have no rail, no crew and no Splicey. What says that words are in danger is there as everywhere. */
function FirstRun() {
  const unplugged = useUnplugged();
  const Welcome = lazily(welcome);
  return (
    <>
      {unplugged ? (
        <Unplugged />
      ) : (
        <Boundary what="This page">
          <Suspense>
            <Welcome />
          </Suspense>
        </Boundary>
      )}
      <StatusLine />
      <RecoveryNotice />
      <LostWords />
      <TooltipHost />
    </>
  );
}

function Studio({ place }: { place: Place }) {
  const [open, setOpen] = useState<Open>(null);
  const [crewOpen, setCrewOpen] = useState(false);
  const close = useMemo(() => () => setOpen(null), []);
  const store = useStore();
  const toggleCrew = () => {
    setCrewOpen(!crewOpen);
    // The panel is there on the next frame, and only then can it take the caret.
    if (!crewOpen) requestAnimationFrame(() => document.querySelector<HTMLElement>(".crew-ask textarea")?.focus());
  };
  const projectId = place.kind === "project" ? place.id : null;
  useStudioCommands(setOpen, toggleCrew);

  return (
    <div className="app" data-place={place.kind} data-crew={crewOpen ? "" : undefined}>
      <Rail />
      <main className="main">
        <Screen place={place} onCrew={toggleCrew} />
      </main>
      <CrewPanel open={crewOpen} onClose={() => setCrewOpen(false)} projectId={projectId} />
      <StatusLine />
      <RecoveryNotice />
      <LostWords />
      <Palette
        open={open === "palette"}
        onClose={close}
        onAsk={
          projectId === null
            ? null
            : (prompt) => {
                askCrew(store, projectId, prompt);
                setCrewOpen(true);
              }
        }
      />
      <KeySheet open={open === "keys"} onClose={close} />
      <CaptureSheet open={open === "capture"} onClose={close} />
      <TooltipHost />
      <Splicey />
    </div>
  );
}

function Screen({ place, onCrew }: { place: Place; onCrew: () => void }) {
  const unplugged = useUnplugged();
  // Home says it under the idea box, which works with no studio at all.
  if (unplugged && !(place.kind === "page" && place.page === "home")) return <Unplugged />;
  if (place.kind === "project") return <ProjectScreen key={place.id} place={place} onCrew={onCrew} />;
  const page = pages.find(({ id }) => id === place.page) ?? pages[0];
  if (!page) return null;
  const Page = lazily(page.load);
  return (
    <Boundary key={page.id} what="This page">
      <Suspense>
        <Page />
      </Suspense>
    </Boundary>
  );
}

function useStudioCommands(setOpen: (open: Open) => void, toggleCrew: () => void): void {
  const store = useStore();
  const capture = () => {
    const place = here();
    if (place.kind === "page" && place.page === "home") document.querySelector<HTMLElement>(".idea textarea")?.focus();
    else setOpen("capture");
  };
  const commands: Command[] = [
    { id: "capture", title: "Capture an idea", group: "Studio", keys: "c", words: "new project film add create", run: capture },
    { id: "palette", title: "Find anything", group: "Studio", keys: "mod+k", run: () => setOpen("palette") },
    ...pages.map((page): Command => ({
      id: `go-${page.id}`,
      title: `Go to ${page.label}`,
      group: "Studio",
      icon: <page.icon />,
      run: () => go(page.id === "home" ? "/" : `/${page.id}`),
    })),
    ...undoCommands(store),
    ...(crew ? [{ id: "crew", title: "Talk to the crew", group: "Studio", keys: "mod+j", run: toggleCrew }] : []),
    { id: "keys", title: "Keyboard shortcuts", group: "Studio", keys: "?", words: "help", run: () => setOpen("keys") },
    ...themes.map(({ id, label }): Command => ({
      id: `theme-${id}`,
      title: `Theme: ${label}`,
      group: "Studio",
      words: "look color dark light mode",
      run: () => setTheme(id),
    })),
  ];
  useCommands(commands);
}

function useTitle(place: Place): void {
  const project = useEntity("project", place.kind === "project" ? place.id : null);
  const page = place.kind === "page" ? pages.find(({ id }) => id === place.page)?.label : null;
  const name = project?.data.title ?? (page === "Home" ? null : page);
  useEffect(() => {
    document.title = name ? `${name} · ALM` : "Artificial Light and Meatballs";
  }, [name]);
}
