import { useEffect, useRef, useState } from "react";
import { bringToKit } from "./bring-to-kit";
import { isPicture } from "../products/IconCard";
import { useDropTarget } from "../media";
import { canTalk, isAllSaid, leaveWordsOut, TalkButton, TalkNote, useTalk } from "../memo";
import { type Product, productAt } from "../products/products";
import { keep, kept } from "../shell/kept";
import { useStore } from "../store";
import { keepLocal } from "../store/local";
import { Button, InlineText } from "../ui";
import { ProductPictures } from "./ProductPictures";
import type { Writer } from "./writer";

type StartProps = { product: Product; writer: Writer; isGoing: boolean; /** Then the lit button is the one that takes it. */ hasDraft: boolean; /** Something is made for it, which says enough to begin with. */ hasWork: boolean; onDraft: () => void };

/** The first page of an empty book. He says what it is, and ALM drafts the rest. */
export function Start({ product, writer: { kit, write }, isGoing, hasDraft, hasWork, onDraft }: StartProps) {
  const store = useStore();
  const name = `kit.start.${product.id}`;
  // Null while it says what the kit says. He can also have cleared it.
  const [typed, setDraft] = useState(() => kept(name));
  const setTyped = (next: string | null) => {
    keep(name, next);
    setDraft(next);
  };
  const { product: said = "" } = kit.data;
  // What he hasn't sent yet stays on this device, whatever happens to the page.
  const text = typed ?? said;
  const field = useRef<HTMLTextAreaElement>(null);
  const box = `kit:${product.id}`;
  const { talking, ...talk } = useTalk({ box, field, save: (all) => { setTyped(all); return keepLocal(`alm.draft.${name}`, all); }, isMain: true, hasParagraphs: true });
  /** He pressed. It waits for the last words he said. */
  const [isSending, setSending] = useState(false);
  const isAllHere = isAllSaid(talking);
  const send = () => {
    talk.stop();
    setSending(true);
  };
  const go = useRef(() => undefined as void);
  const save = () => {
    if (typed === null) return;
    if (text.trim() !== said.trim()) write("Say what it is", { product: text.trim() || null });
    setTyped(null);
  };
  go.current = () => {
    setSending(false);
    if (talking.isMissing) return;
    save();
    onDraft();
  };
  useEffect(() => {
    if (isSending && isAllHere) go.current();
  }, [isSending, isAllHere]);
  const add = (files: readonly File[]) => {
    const pictures = files.filter(isPicture);
    if (pictures.length < files.length) store.say("ALM can look at pictures here. For anything else, paste the words.");
    if (pictures.length === 0) return;
    void store.uploads.add(pictures, {
      projectId: null, silentOnly: false, goal: { to: "library" },
      onStored: (id) => void bringToKit(store, id, (own) => {
        // The first can have started the next version of the kit.
        const now = (productAt(store, kit.id)?.kit ?? kit).data.productAssetIds ?? [];
        write("Add a picture of it", { productAssetIds: [...new Set([...now, own])] });
      }),
    });
  };
  const { over, target } = useDropTarget(({ files }) => add(files), "files");
  const { iconAssetId, logoAssetIds, lookAssetIds = [], productAssetIds = [] } = kit.data;
  const canStart = !isGoing && (text.trim() !== "" || hasWork || iconAssetId !== undefined || logoAssetIds.length + lookAssetIds.length + productAssetIds.length > 0);
  return (
    <section className="kit-start" aria-label="What it is" data-over={over ? "" : undefined} {...target}>
      <div className="kit-start-line">
        <InlineText
          ref={field}
          label="What it is"
          placeholder={`What is ${product.name}? Say it, paste it, or drop pictures here.`}
          multiline
          keepsBreaks
          value={text}
          onChange={(next, before) => {
            talk.follow(before, next);
            setTyped(next);
          }}
          onSubmit={() => canStart && send()}
          onBlur={() => isAllHere && save()}
        />
        {canTalk() && <TalkButton talking={talking} isSending={isSending} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
      </div>
      <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(box)} />
      <footer>
        <Button {...(!hasDraft && { look: "primary" as const })} keys="mod+enter" disabled={!canStart} onClick={send}>
          {isGoing ? "ALM is writing…" : hasDraft ? "Draft it again" : "Draft the rest"}
        </Button>
        <span>ALM reads this and what you made for it. You decide what stays.</span>
      </footer>
      <ProductPictures kit={kit} readOnly={false} write={write} />
    </section>
  );
}
