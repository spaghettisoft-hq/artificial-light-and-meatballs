import { useRef, useState } from "react";
import type { EntityOf } from "../protocol";
import { useCommands } from "../shell/commands";
import { same, useStore } from "../store";
import { Button } from "../ui";
import { Copy, Download, Share } from "../ui/icons";
import { asFile, canCopy, canShare, copyFile, download, makeFiles } from "./files";

type Act = "copy" | "share" | "download";
type Phase = "idle" | "working" | "ready" | "done";
type State = { act: Act; phase: Phase } | null;
/** A file that waits for a tap, and what the cut looked like when he asked for it. */
type Prepared = { file: File; cutId: string; look: unknown };

const DONE_MS = 1800;
const lookOf = (cut: EntityOf<"cut"> | undefined) => cut && { sections: cut.data.sections, signs: cut.data.signs, mix: cut.data.mix, format: cut.data.format };
const isCalled = (error: unknown, name: string): boolean => typeof error === "object" && error !== null && "name" in error && error.name === name;
const WORDS: Record<Act, Partial<Record<Phase, string>>> = {
  copy: { idle: "Copy", working: "Copying", done: "Copied" },
  share: { idle: "Share", working: "Getting it ready", ready: "Tap to share", done: "Shared" },
  download: { idle: "Download", working: "Making the file", done: "Downloaded" },
};

/**
 * Takes it out of ALM. What goes straight into a chat leads, and the file comes second. `cutToTake` saves
 * whatever he is still typing, and says which cut has it.
 */
export function FileButtons({ cutToTake, preset, mime }: { cutToTake: () => string; preset: string; mime: "image/png" | "video/mp4" }) {
  const store = useStore();
  const [state, setState] = useState<State>(null);
  const timer = useRef(0);
  const prepared = useRef<Prepared | null>(null);
  const able: Act[] = [...(canCopy(mime) ? ["copy" as const] : []), ...(canShare(mime) ? ["share" as const] : []), "download"];
  // Two are enough. A phone's share sheet saves the file too.
  const acts = able.slice(0, 2);
  const [lead = "download"] = acts;

  const finish = (act: Act) => {
    setState({ act, phase: "done" });
    timer.current = window.setTimeout(() => setState(null), DONE_MS);
  };

  /** A browser opens its share sheet only right after a tap. When the file took too long, the next tap opens it. */
  const openSheet = async (made: Prepared) => {
    prepared.current = made;
    try {
      await navigator.share({ files: [made.file] });
      prepared.current = null;
      finish("share");
    } catch (error) {
      if (!isCalled(error, "NotAllowedError")) throw error;
      setState({ act: "share", phase: "ready" });
    }
  };

  const run = async (act: Act) => {
    if (state?.phase === "working") return;
    window.clearTimeout(timer.current);
    const cutId = cutToTake();
    // What he sees, and not its revision, which stays the same until the studio has his edit.
    const look = lookOf(store.get("cut", cutId));
    try {
      if (act === "share" && prepared.current?.cutId === cutId && same(prepared.current.look, look)) {
        await openSheet(prepared.current);
        return;
      }
      setState({ act, phase: "working" });
      const file = makeFiles(store, cutId, [preset]).then(([made]) => {
        if (!made) throw new Error("That file didn’t come out. Try again.");
        return made;
      });
      if (act === "copy") {
        await copyFile(mime, file).catch(async () => {
          // The clipboard only says no. A file that failed says why.
          await file;
          throw new Error("This browser wouldn’t take it. Download it instead.");
        });
      } else if (act === "share") {
        await openSheet({ file: await asFile(await file), cutId, look });
        return;
      } else download(await file);
      finish(act);
    } catch (error) {
      setState(null);
      // Closing the share sheet is not a problem.
      if (isCalled(error, "AbortError")) return;
      store.say(error instanceof Error ? error.message : "That didn’t work. Try again.");
    }
  };

  useCommands(acts.map((act) => ({ id: `file-${act}`, title: `${WORDS[act].idle} this one`, group: "Finish", keys: [...(act === lead ? ["mod+enter"] : []), ...(act === "download" ? ["mod+s"] : [])], run: () => void run(act) })));

  return (
    <div className="file-buttons">
      {acts.map((act) => {
        const words = WORDS[act];
        const phase = state?.act === act ? state.phase : "idle";
        const Icon = act === "copy" ? Copy : act === "share" ? Share : Download;
        return (
          <Button key={act} look={act === lead ? "primary" : "plain"} icon={<Icon />} aria-busy={phase === "working"} data-phase={phase} onClick={() => void run(act)}>
            {/* All its words are there, so the button never changes size. */}
            <span className="file-words">
              {Object.entries(words).map(([each, text]) => (
                <span key={each} aria-hidden={each !== phase} data-shown={each === phase ? "" : undefined}>
                  {text}
                </span>
              ))}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
