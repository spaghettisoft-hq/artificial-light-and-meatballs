import { useEffect, useState } from "react";
import { newId } from "../protocol";
import { useCommands } from "../shell/commands";
import { RequestError, type Store, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { Download } from "../ui/icons";

const FILES = [
  { kind: "pptx", name: "PowerPoint", detail: "Words you can edit, your clips and your notes" },
  { kind: "pdf", name: "PDF", detail: "One picture for each slide, to send around" },
] as const;
type Kind = (typeof FILES)[number]["kind"];

const AWAY = "The studio is out of reach. Try again when it is back.";

class NotSent extends Error {
  override name = "NotSent";
}

/** Resolves once the studio has every edit and file of this film. Rejects when that will not happen by itself. */
export function everythingSent(store: Store, projectId: string): Promise<void> {
  store.endBurst();
  return new Promise((resolve, reject) => {
    const stops: (() => void)[] = [];
    const look = () => {
      const unsent = store.unsentIn(projectId);
      if (unsent === "sending" && store.status !== "offline") return;
      for (const stop of stops) stop();
      if (unsent === "nothing") resolve();
      else reject(new NotSent(unsent === "held" ? "An edit in this talk waits for your decision. Settle it in Script, then export again." : AWAY));
    };
    stops.push(store.subscribe(look), store.uploads.subscribe(look));
    look();
  });
}

/** One press, then the file arrives. PowerPoint has words he can edit, the clips and his notes. */
export function ExportTalk({ projectId }: { projectId: string }) {
  const store = useStore();
  const [asked, setAsked] = useState<{ id: string; kind: Kind } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const job = useSelect((each) => each.get("job", asked?.id));
  const status = job?.data.status;
  const file = useSelect((each) => each.get("asset", String(job?.data.result?.assetId ?? "")));
  const address = file && `/media/${file.data.sha256}?name=${encodeURIComponent(file.data.name)}`;

  const make = (kind: Kind) => {
    const id = newId();
    setProblem(null);
    setAsked({ id, kind });
    // The studio makes the file from what it has, so his last words go first.
    everythingSent(store, projectId)
      .then(() => store.api.createJob({ id, type: "render", projectId, input: { preset: kind } }))
      .catch((error: unknown) => {
        setAsked(null);
        setProblem(error instanceof NotSent || error instanceof RequestError ? error.message : AWAY);
      });
  };
  useEffect(() => {
    if (!address) return;
    const link = document.createElement("a");
    link.href = address;
    link.download = "";
    link.click();
  }, [address]);

  const failed = problem ?? (status === "failed" ? job?.data.error : undefined);
  const isBusy = asked !== null && !address && failed === undefined && status !== "cancelled";
  useCommands(FILES.map(({ kind, name }) => ({ id: `export-${kind}`, title: `Export ${name}`, group: "Export", words: "slides file download send", ...(kind === "pptx" && { keys: "mod+e" }), run: () => !isBusy && make(kind) })));
  return (
    <div className="talk-files">
      <ul>
        {FILES.map(({ kind, name, detail }) => (
          <li key={kind}>
            <Button look={kind === "pptx" ? "primary" : "plain"} icon={<Download />} disabled={isBusy} {...(kind === "pptx" && { keys: "mod+e" })} onClick={() => make(kind)}>
              {`Export ${name}`}
            </Button>
            <p>{detail}</p>
          </li>
        ))}
      </ul>
      {isBusy && <p role="status">{job?.data.progress?.message ?? `Making the ${FILES.find(({ kind }) => kind === asked.kind)?.name}`}</p>}
      {failed && (
        <p className="talk-failed" role="alert">
          {failed}
        </p>
      )}
      {address && (
        <a href={address} download>
          {file.data.name}
        </a>
      )}
    </div>
  );
}
