// The real store and the real text field, with nothing around them that a new room could change.
//   /e2e/bench.html?project={id}
import "../src/theme/base.css";
import "../src/ui/ui.css";
import "../src/shell/shell.css";
import { createRoot } from "react-dom/client";
import { installSprings } from "../src/motion";
import { listenForKeys, useCommands } from "../src/shell/commands";
import { EditableText } from "../src/shell/EditableText";
import { LostWords } from "../src/shell/LostWords";
import { StatusLine } from "../src/shell/StatusLine";
import { undoCommands } from "../src/shell/undo";
import { Api, Store, StoreProvider, useBeats, useSelect, useStore } from "../src/store";

const project = new URLSearchParams(location.search).get("project") ?? "";

function Bench() {
  const store = useStore();
  const scenes = useSelect((each) => each.list("scene", project));
  const beats = useBeats(project);
  useCommands([...undoCommands(store), { id: "c", title: "Capture", group: "Bench", keys: "c", run: () => document.body.setAttribute("data-captured", "") }]);
  return (
    <main style={{ padding: 40, display: "grid", gap: 16 }}>
      {scenes.map((scene) => (
        <section key={scene.id} data-scene={scene.id}>
          <EditableText kind="scene" id={scene.id} field="title" label="Title" />
          {beats
            .filter((beat) => beat.data.sceneId === scene.id)
            .map((beat) => (
              <div key={beat.id} data-beat={beat.id}>
                <EditableText kind="beat" id={beat.id} field="line" label="Line" multiline />
              </div>
            ))}
        </section>
      ))}
      <LostWords />
      <StatusLine />
    </main>
  );
}

declare global {
  interface Window {
    words: Store;
  }
}

const root = document.getElementById("root");
installSprings();
listenForKeys();
const store = await Store.open({ database: "alm", api: new Api() });
store.projectOnScreen = project;
window.words = store;
if (root) {
  createRoot(root).render(
    <StoreProvider store={store}>
      <Bench />
    </StoreProvider>,
  );
}
store.start();
