import { useEffect, useState } from "react";
import { startNext } from "../cut/next-version";
import { type LostEdit, same, type Store, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { AlsoGoes } from "./AlsoGoes";
import { useClaims } from "./claims";
import { go, here, hrefTo } from "./router";

/** A field that is about to show the choice itself gets this long to say so. */
const SETTLE_MS = 300;

/** Words of the director's that the studio did not take and that have no field on screen, with a way to keep them. */
export function LostWords() {
  const store = useStore();
  const isClaimed = useClaims();
  const lost = useSelect((each) => each.lostEdits(), same);
  const edit = lost.find(({ changeId }) => !isClaimed(changeId));
  const [settled, setSettled] = useState<string | null>(null);
  const changeId = edit?.changeId ?? null;
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(changeId), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [changeId]);
  if (!edit || settled !== changeId) return null;

  const { words, why, theirs, alsoGoes, isFixed } = edit;
  const button = { deleted: "Put it back", changed: "Keep mine", refused: isFixed ? "Make a new version" : "Try again" }[why];
  const keep = () => {
    if (why === "deleted") void store.bringBack(edit.changeId);
    else if (isFixed) goOn(store, edit.id);
    else store.resolve(edit.changeId, "yours");
  };
  return (
    <aside className="lost-words" role="alertdialog" aria-label="Words that need a decision">
      <p>{reason(edit)}</p>
      <div className="lost-words-text">
        {words.map((text) => (
          <q key={text}>{text}</q>
        ))}
      </div>
      {theirs !== undefined && (
        <div className="lost-words-theirs">
          <span>Now it says</span>
          <q>{theirs}</q>
        </div>
      )}
      <AlsoGoes button={button} words={alsoGoes} />
      <div>
        <Button look="primary" onClick={keep}>
          {button}
        </Button>
        <Button look="quiet" onClick={() => store.resolve(edit.changeId, "theirs")}>
          {why === "changed" ? "Use theirs" : "Let it go"}
        </Button>
      </div>
    </aside>
  );
}

/** Puts what he did to an approved cut in the next one, and takes him along when he is looking at it. */
function goOn(store: Store, cutId: string): void {
  const cut = store.get("cut", cutId);
  if (!cut?.projectId) return;
  const next = startNext(store, { ...cut, projectId: cut.projectId }, "Keep your words");
  const place = here();
  if (place.kind === "project" && place.at.cut === cutId) go(hrefTo({ cut: next.cutId }), { replace: true });
}

function reason({ entity, why, message }: LostEdit): string {
  const title = entity && "title" in entity.data ? entity.data.title : "";
  const name = title ? `“${title}”` : entity?.kind === "beat" ? "This line" : "This";
  if (why === "deleted") return `${name} was deleted while you were writing in it.`;
  if (why === "changed") return `${name} changed while you were writing in it.`;
  return `${message ?? "The studio could not take this."} Your words are still here.`;
}
