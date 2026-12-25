import { useRef } from "react";
import { linkIn } from "../home/capture";
import { pictureOf } from "../projects/film-facts";
import { EditableText } from "../shell/EditableText";
import { losesSound, useEntity, useIncoming, useSelect, useStore } from "../store";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Link, Paperclip, X } from "../ui/icons";

/**
 * Things to borrow from, each with a note on what to take. Paste a link or a picture, drop a file,
 * or pick one. The writers read the notes, and see the pictures.
 */
export function References({ projectId }: { projectId: string }) {
  const store = useStore();
  const references = useSelect((each) => each.list("reference", projectId));
  const project = useEntity("project", projectId);
  const coming = useIncoming().filter((one) => one.projectId === projectId && one.goal.to === "references");
  const picker = useRef<HTMLInputElement>(null);
  const attach = (files: Iterable<File>) => {
    for (const file of files) void store.uploads.attach(projectId, file, losesSound(file, project?.data));
  };
  const addLink = (text: string): boolean => {
    const url = linkIn(text);
    if (!url) return false;
    store.change("Attach a link", (tx) => tx.create("reference", { projectId, data: { url, title: new URL(url).hostname.replace(/^www\./, ""), borrow: "" } }));
    return true;
  };
  return (
    <ul
      className="references"
      aria-label="To borrow from"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        attach(event.dataTransfer.files);
      }}
    >
      {references.map(({ id, data }) => (
        <li key={id}>
          <Thing assetId={data.assetId} url={data.url} title={data.title} />
          <EditableText kind="reference" id={id} field="borrow" label={`What to borrow from ${data.title}`} placeholder="What should they take from it?" />
          <IconButton label={`Remove ${data.title}`} icon={<X />} onClick={() => store.change("Remove a reference", (tx) => tx.delete(id))} />
        </li>
      ))}
      {coming.map(({ id, name }) => (
        <li key={id} className="reference-coming">
          {name}
        </li>
      ))}
      <li className="reference-add">
        <BareButton type="button" onClick={() => picker.current?.click()}>
          <Paperclip />
        </BareButton>
        <input
          aria-label="Paste a link or a picture to borrow from"
          placeholder={references.length > 0 ? "Another one" : "Paste a link, a picture or a clip to borrow from"}
          data-own-undo=""
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            if (files.length === 0 && !addLink(event.clipboardData.getData("text"))) return;
            event.preventDefault();
            attach(files);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && addLink(event.currentTarget.value)) event.currentTarget.value = "";
          }}
        />
        <input
          ref={picker}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(event) => {
            attach(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
          }}
        />
      </li>
    </ul>
  );
}

function Thing({ assetId, url, title }: { assetId?: string | undefined; url?: string | undefined; title: string }) {
  const picture = useSelect((store) => pictureOf(store, assetId));
  if (picture) return <img src={picture} alt={title} />;
  if (!url) return <span className="reference-name">{title}</span>;
  return (
    <a className="reference-name" href={url} target="_blank" rel="noreferrer">
      <Link />
      {title}
    </a>
  );
}
