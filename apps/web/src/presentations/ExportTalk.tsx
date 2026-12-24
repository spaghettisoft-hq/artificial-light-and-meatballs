import { useEffect, useRef, useState } from "react";
import { newId } from "../protocol";
import { RequestError, type Store, useSelect, useStore } from "../store";
import { Button, MenuList } from "../ui";
import { Download } from "../ui/icons";

const KINDS = { pptx: "PowerPoint", pdf: "PDF" } as const;
type Kind = keyof typeof KINDS;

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
      else reject(new NotSent(unsent === "held" ? "An edit in this talk waits for your decision. Settle it in Write, then export again." : AWAY));
    };
    stops.push(store.subscribe(look), store.uploads.subscribe(look));
    look();
  });
}

/** One press, then the file arrives. PowerPoint has words he can edit, the clips and his notes. */
export function ExportTalk({ projectId }: { projectId: string }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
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
  return (
    <>
      {isBusy && (
        <span className="talk-export" role="status">
          {job?.data.progress?.message ?? `Making the ${KINDS[asked.kind]}`}
        </span>
      )}
      {failed && <span className="talk-export" role="alert">{failed}</span>}
      {address && (
        <a className="talk-export" href={address} download>
          {file.data.name}
        </a>
      )}
      <Button ref={button} look="quiet" icon={<Download />} aria-haspopup="menu" aria-expanded={open} disabled={isBusy} onClick={() => setOpen((was) => !was)}>
        Export
      </Button>
      <MenuList
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        label="Export"
        align="end"
        items={(Object.keys(KINDS) as Kind[]).map((kind) => ({
          id: kind,
          label: KINDS[kind],
          detail: kind === "pptx" ? "With your notes" : "To send around",
          onSelect: () => make(kind),
        }))}
      />
    </>
  );
}
