import "../../theme/base.css";
import "../../ui/ui.css";
import "./lab.css";
import { Fragment, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Film } from "../../film";
import { installSprings } from "../../motion";
import { listenForKeys } from "../../shell/commands";
import { TooltipHost } from "../../ui";
import type { FilmPlayer } from "../player";
import { bench, type Bench } from "./bench";
import { Lab } from "./Lab";

declare global {
  interface Window {
    bench: Bench;
    /** The film on the page, for tests that need to find things in it. */
    lab?: { film: Film; player: FilmPlayer };
  }
}

window.bench = bench;
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "studio-dark";
installSprings();
listenForKeys();
const root = document.getElementById("lab");
// `?bare` leaves the page empty, so tests can measure the engine on its own.
if (root && !new URLSearchParams(location.search).has("bare")) {
  bench.loadManifest().then(
    (manifest) => {
      root.replaceChildren();
      // `?once` mounts once, as the built app does. Strict mode makes every video twice.
      const Mode = new URLSearchParams(location.search).has("once") ? Fragment : StrictMode;
      createRoot(root).render(
        <Mode>
          <Lab manifest={manifest} />
          <TooltipHost />
        </Mode>,
      );
    },
    (error: Error) => {
      root.textContent = error.message;
    },
  );
}
