import { useCallback, useEffect, useRef, useState } from "react";
import { type Audience, canCopy, copyFile, download, makeFiles, whenSent } from "../artboard/files";
import { setRights } from "../library/rights";
import { does } from "../ui/is";
import type { ExportProblem } from "../protocol";
import { useCommands } from "../shell/commands";
import { pageHref } from "../shell/router";
import { useSelect, useStore } from "../store";
import { Button, Popover, SegmentedControl } from "../ui";
import { Copy, Download } from "../ui/icons";
import { unreadLine } from "./names";
import { findUnread, Unread, useUnread } from "./Unread";
import type { Cut, Made } from "./versions";

type File = "png" | "jpg" | "pdf";
const FILES: { value: File; label: string }[] = [
  { value: "png", label: "PNG" },
  { value: "jpg", label: "JPG" },
  { value: "pdf", label: "PDF" },
];
const DONE_MS = 1800;
const MOST_SHOWN = 3;

type ExportProps = {
  cut: Cut;
  sizes: readonly Made[];
  /** Saves words he is still typing, so they are in the file. */
  beforeFile: () => void;
};

const sentence = (error: unknown): string => (error instanceof Error && error.name !== "TypeError" ? error.message : "The studio is out of reach. Your work is safe here, and the file can be made when it is back.");

/** Copies the picture, or makes files of it. */
export function ExportButton({ cut, sizes, beforeFile }: ExportProps) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"working" | "done" | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const copy = () => {
    beforeFile();
    setCopied("working");
    const file = makeFiles(store, cut.id, ["picture"]).then(([made]) => {
      if (!made) throw new Error("That file didn’t come out. Try again.");
      return made;
    });
    copyFile("image/png", file).then(
      async () => {
        setCopied("done");
        window.setTimeout(() => setCopied(null), DONE_MS);
        const [unread] = await findUnread(store, [cut.id]);
        if (unread) store.say(`It is copied. ${unreadLine(unread.slots)}`);
      },
      async () => {
        setCopied(null);
        store.say(await file.then(() => "This browser wouldn’t take it. Export it instead.", sentence));
      },
    );
  };
  const start = () => {
    beforeFile();
    setOpen(true);
  };
  useCommands([
    { id: "picture-export", title: "Export", group: "Picture", keys: "mod+e", run: start },
    ...(canCopy("image/png") ? [{ id: "picture-copy", title: "Copy the picture", group: "Picture", keys: "mod+enter", run: copy }] : []),
  ]);
  return (
    <>
      {canCopy("image/png") && (
        <Button icon={<Copy />} aria-busy={copied === "working"} data-tip="Copy the picture" data-tip-keys="mod+enter" onClick={copy}>
          {copied === "done" ? "Copied" : copied === "working" ? "Copying" : "Copy"}
        </Button>
      )}
      <Button ref={button} look="primary" icon={<Download />} aria-haspopup="dialog" aria-expanded={open} onClick={start}>
        Export
      </Button>
      <Popover open={open} onClose={close} anchor={button} label="Export" side="top" align="end" className="picture-export">
        <ExportCard cut={cut} sizes={sizes} onDone={close} />
      </Popover>
    </>
  );
}

function ExportCard({ cut, sizes, onDone }: { cut: Cut; sizes: readonly Made[]; onDone: () => void }) {
  const store = useStore();
  const [file, setFile] = useState<File>("png");
  const [isSet, setSet] = useState(false);
  const [isWorking, setWorking] = useState(false);
  const [trouble, setTrouble] = useState<string>();
  const { problems, isChecked } = useRightsCheck(cut);
  const wanted = isSet ? sizes : sizes.filter((each) => each.cut.id === cut.id);
  const unread = useUnread(wanted);
  const make = async (audience: Audience) => {
    setWorking(true);
    setTrouble(undefined);
    try {
      for (const each of wanted) {
        const [made] = await makeFiles(store, each.cut.id, [file === "png" ? "picture" : `picture-${file}`], audience);
        if (made) download(made);
      }
      // Another device can have changed it while the file was made. Then the file has that.
      const late = (await findUnread(store, wanted.map((each) => each.cut.id))).filter(({ cutId }) => !unread?.some((each) => each.cutId === cutId));
      if (late[0]) store.say(`The file is made. ${unreadLine(late[0].slots)}`);
      onDone();
    } catch (error) {
      setTrouble(sentence(error));
    } finally {
      setWorking(false);
    }
  };
  const isHeld = problems.length > 0;
  return (
    <>
      <SegmentedControl label="Kind of file" value={file} options={FILES} onChange={setFile} />
      {sizes.length > 1 && (
        <SegmentedControl
          label="Which sizes"
          value={isSet ? "all" : "one"}
          options={[
            { value: "one", label: "This size" },
            { value: "all", label: `All ${sizes.length} sizes` },
          ]}
          onChange={(value) => setSet(value === "all")}
        />
      )}
      {unread && unread.length > 0 && <Unread found={unread} />}
      {isHeld && <Problems problems={problems} />}
      {trouble && <p className="export-trouble">{trouble}</p>}
      <Button data-autofocus="" look="primary" disabled={(!isChecked || !unread) && !trouble} aria-busy={isWorking} onClick={() => void make(isHeld ? "private" : "public")}>
        {isWorking ? "Making it" : isHeld ? "Export for yourself only" : wanted.length > 1 ? `Export ${wanted.length} files` : "Export the file"}
      </Button>
    </>
  );
}

/** Asks the same question a film's export asks: may this go out? Again whenever the rights change of a file on it, or of whatever holds it back. */
export function useRightsCheck(cut: Cut): { problems: readonly ExportProblem[]; isChecked: boolean } {
  const store = useStore();
  const [answer, setAnswer] = useState<{ problems: readonly ExportProblem[] } | null>(null);
  const [section] = cut.data.sections;
  const files = section?.type === "card" ? [section.background, section.logoAssetId, section.fontAssetId] : [];
  // What holds it back can lie behind a file, such as the clip that a frame came from.
  const behind = answer?.problems ?? [];
  const rights = useSelect((each) => [...files.map((id) => each.get("asset", id)?.rev), ...behind.map(({ id }) => (each.get("asset", id) ?? each.get("character", id))?.rev)].join());
  useEffect(() => {
    let isHere = true;
    void whenSent(store, cut.id)
      .then(() => store.api.checkExport(cut.id, "public"))
      .then(
        (problems) => isHere && setAnswer({ problems }),
        // The export itself asks again, and says why not.
        () => isHere && setAnswer({ problems: [] }),
      );
    return () => {
      isHere = false;
    };
  }, [store, cut.id, cut.rev, rights]);
  return { problems: answer?.problems ?? [], isChecked: answer !== null };
}

function Problems({ problems }: { problems: readonly ExportProblem[] }) {
  const store = useStore();
  const files = problems.flatMap(({ kind, id }) => (kind === "asset" && id ? [id] : []));
  const unknown = files.filter((id) => store.get("asset", id)?.data.rights === "unknown");
  const shown = problems.length > MOST_SHOWN + 1 ? problems.slice(0, MOST_SHOWN) : problems;
  return (
    <div className="export-rights">
      <ul>
        {shown.map(({ message, kind, id }) => (
          <li key={`${id}${message}`}>{kind === "asset" && id ? <a href={pageHref("library", id)}>{message}</a> : message}</li>
        ))}
        {shown.length < problems.length && <li>And {problems.length - shown.length} more files.</li>}
      </ul>
      {unknown.length > 0 && (
        <Button {...does("Says that we may use these files", { isFinal: true })} onClick={() => setRights(store, unknown, "cleared", "The director said so when they exported it.")}>{unknown.length === 1 ? "We may use it" : "We may use them"}</Button>
      )}
    </div>
  );
}
