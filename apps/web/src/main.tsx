import "./theme/base.css";
import "./ui/ui.css";
import "./projects/cover.css";
import "./shell/shell.css";
import "./shell/touch.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installSprings } from "./motion";
import { followReleases } from "./shell/new-release";
import { resumeWork } from "./crew/jobs";
import { runOrders } from "./review/orders";
import { App } from "./shell/App";
import { Boundary } from "./shell/Boundary";
import { listenForKeys } from "./shell/commands";
import { openMemos } from "./memo";
import { landEarlyKeeps } from "./writers/early";
import { registerFinders } from "./shell/finders";
import { preloadAll, preloadPlace } from "./shell/rooms";
import { here, startRouter } from "./shell/router";
import { adaptToTouch } from "./shell/touch";
import { startUiAgent } from "./splicey/agent";
import { Api, Store, StoreProvider } from "./store";
import { openDrafts } from "./home/draft";
import { restoreLocal } from "./store/local";

/** The audience's window is one talk and nothing else: /show/{project} */
const show = /^\/show\/([^/]+)/.exec(location.pathname)?.[1];

installSprings();
adaptToTouch();
// That window must not become the place the app opens at.
if (!show) {
  startRouter();
  registerFinders();
  startUiAgent();
}
listenForKeys();

// A file dropped beside a target must not replace the app.
for (const type of ["dragover", "drop"]) window.addEventListener(type, (event) => event.preventDefault());

async function start(root: HTMLElement): Promise<void> {
  if (show) return startShow(root, decodeURIComponent(show));
  // The first screen's code and this device's data load together. Neither waits for the studio.
  const [store] = await Promise.all([Store.open({ database: "alm", api: new Api() }), preloadPlace(here()), restoreLocal("alm").then(openDrafts)]);
  createRoot(root).render(
    <StrictMode>
      <StoreProvider store={store}>
        <Boundary what="ALM">
          <App />
        </Boundary>
      </StoreProvider>
    </StrictMode>,
  );
  store.start();
  resumeWork(store);
  landEarlyKeeps(store);
  // Whatever he was saying when the app last closed still becomes words.
  void openMemos(store, "alm");
  // Notes he sent while the studio was away go out from any page.
  runOrders(store);
  followReleases(store);
  // The rest, once this one has settled.
  setTimeout(() => {
    void preloadAll();
    // What he said on a card before the app last closed is answered in whatever room he is.
    void import("./cards/cards").then(({ resumeCards }) => resumeCards(store));
  }, 800);
}

async function startShow(root: HTMLElement, projectId: string): Promise<void> {
  const [store, { Audience }] = await Promise.all([Store.open({ database: "alm", api: new Api() }), import("./presentations/Audience")]);
  store.projectOnScreen = projectId;
  createRoot(root).render(
    <StrictMode>
      <StoreProvider store={store}>
        <Audience projectId={projectId} />
      </StoreProvider>
    </StrictMode>,
  );
  store.start();
}

const root = document.getElementById("root");
if (root) void start(root);
