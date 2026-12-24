import { isTyping } from "../ui/keys";

/** Longer than between two reports of where a dragged thing is. */
const GONE_MS = 600;

const picturesIn = (transfer: DataTransfer | null): File[] => [...(transfer?.files ?? [])].filter(({ type }) => type.startsWith("image/"));

type Taker = { give: (files: File[]) => void; /** A file is over the page, and nothing under it wants it. */ peek: (isNear: boolean) => void };

/** Pictures that are pasted or dropped where nothing on the page has a use for them. */
export function listenForPictures({ give, peek }: Taker): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  const paste = (event: ClipboardEvent) => {
    const files = picturesIn(event.clipboardData);
    if (files.length === 0 || event.defaultPrevented) return;
    // Text he pastes into a text stays text. A file from the Finder brings its name as text, and is still a file.
    const text = event.clipboardData?.getData("text/plain").trim();
    if (isTyping(event.target) && text && !files.some(({ name }) => text.includes(name))) return;
    event.preventDefault();
    give(files);
  };
  // Behind everything else that listens on the window, also what came later, so that each page has its say first.
  window.addEventListener("paste", (event) => {
    // Into his own field it is for him, whatever the page has a use for.
    if (event.target instanceof Element && event.target.closest(".splicey")) {
      paste(event);
      if (event.defaultPrevented) event.stopPropagation();
      return;
    }
    window.removeEventListener("paste", paste);
    window.addEventListener("paste", paste, { signal });
  }, { capture: true, signal });

  /** A picture of the page itself, on its way somewhere. */
  let isOwn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isFile = ({ dataTransfer, defaultPrevented }: DragEvent) => !isOwn && !defaultPrevented && dataTransfer?.types.includes("Files") === true;
  const gone = () => {
    clearTimeout(timer);
    peek(false);
  };
  window.addEventListener("dragstart", () => (isOwn = true), { capture: true, signal });
  window.addEventListener("dragend", () => (isOwn = false), { capture: true, signal });
  // What was dragged may be gone from the page by now, and then nobody hears that it ended.
  window.addEventListener("drop", () => void setTimeout(() => (isOwn = false)), { capture: true, signal });
  // On the document, because the window refuses every file so that the browser doesn't open it.
  document.addEventListener("dragover", (event) => {
    if (!isFile(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    peek(true);
    clearTimeout(timer);
    timer = setTimeout(gone, GONE_MS);
  }, { signal });
  document.addEventListener("drop", (event) => {
    if (!isFile(event)) return;
    event.preventDefault();
    gone();
    const files = picturesIn(event.dataTransfer);
    if (files.length > 0) give(files);
  }, { signal });
  return () => {
    clearTimeout(timer);
    listening.abort();
  };
}
