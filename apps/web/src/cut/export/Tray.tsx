import { downloadUrl, posterOf, sizeText, Wave } from "../../media";
import type { EntityOf } from "../../protocol";
import { useSelect, useStore } from "../../store";
import { IconButton } from "../../ui";
import { Copy, Download, FileText } from "../../ui/icons";

type Job = EntityOf<"job">;
const idsOf = ({ data: { result } }: Job): string[] => (Array.isArray(result?.assetIds) ? result.assetIds.filter((id) => typeof id === "string") : []);

/** The finished files. Drag one out, copy it or download it. */
export function Tray({ job }: { job: Job }) {
  return <TrayOf made={[{ job }]} />;
}

/** The finished files of several exports in one list. `name` says which cut each is from. */
export function TrayOf({ made }: { made: readonly { job: Job; name?: string }[] }) {
  const files = useSelect((store) => made.flatMap(({ job }) => idsOf(job).flatMap((id) => store.get("asset", id) ?? [])));
  const nameOf = (id: string) => made.find(({ job }) => idsOf(job).includes(id))?.name;
  return (
    <ul className="tray" aria-label="Finished files">
      {files.map((file) => (
        <File key={file.id} file={file} from={nameOf(file.id)} />
      ))}
    </ul>
  );
}

function File({ file: { id, data }, from }: { file: EntityOf<"asset">; from: string | undefined }) {
  const store = useStore();
  const href = downloadUrl(data);
  const poster = posterOf(data);
  const kind = shortName(data.name);
  const short = from ? `${kind} of ${from}` : kind;
  if (!href) return null;
  const full = new URL(href, location.href).href;
  const copy = async () => {
    try {
      const isPicture = data.media === "image" && typeof ClipboardItem !== "undefined";
      // A browser can put a picture on the clipboard, and of anything else only its address.
      await navigator.clipboard.write([isPicture ? new ClipboardItem({ "image/png": toPng(full) }) : new ClipboardItem({ "text/plain": new Blob([full], { type: "text/plain" }) })]);
      store.say(isPicture ? "The picture is copied." : "A link to the file is copied.");
    } catch {
      store.say("This browser did not let ALM copy that. Download it instead.");
    }
  };
  return (
    <li>
      <a
        href={href}
        download={data.name}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData("DownloadURL", `${data.mime}:${data.name.replaceAll(":", " ")}:${full}`);
          event.dataTransfer.setData("text/uri-list", full);
        }}
      >
        <span className="tray-picture">{poster ? <img src={poster} alt="" draggable={false} /> : data.media === "audio" ? <Wave id={id} peaks={data.derived.peaks} /> : <FileText />}</span>
        <span className="tray-name">
          {kind}
          {from && <small>{from}</small>}
        </span>
        <span className="data">{sizeText(data.bytes)}</span>
      </a>
      <IconButton label={data.media === "image" ? `Copy ${short}` : `Copy a link to ${short}`} icon={<Copy />} onClick={() => void copy()} />
      <a className="icon-button" href={href} download={data.name} aria-label={`Download ${short}`} data-tip="Download">
        <Download />
      </a>
    </li>
  );
}

const NAMES: readonly [ending: RegExp, name: string][] = [
  [/, master\.mp4$/, "Master"], [/, 9x16(, captions)?\.mp4$/, "9:16"], [/, 1x1(, captions)?\.mp4$/, "1:1"], [/\.mp4$/, "Web"], [/ captions\.srt$/, "Captions, SRT"],
  [/ captions\.vtt$/, "Captions, VTT"], [/ dialogue\.flac$/, "Dialogue"], [/ effects\.flac$/, "Effects"], [/ music\.flac$/, "Music"], [/ poster\.jpg$/, "Poster"], [/ guest page\.zip$/, "Guest page"],
];
const shortName = (name: string): string => NAMES.find(([ending]) => ending.test(name))?.[1] ?? name;

async function toPng(url: string): Promise<Blob> {
  const picture = await createImageBitmap(await (await fetch(url)).blob());
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext("2d")?.drawImage(picture, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("This picture can’t be copied."))), "image/png"));
}
