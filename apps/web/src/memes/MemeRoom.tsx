import "../artboard/bench.css";
import "./memes.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bringIn } from "../images/bring-in";
import { type Drop, useDropTarget } from "../media";
import { useProjectFilm } from "../player";
import { go, hrefTo, useSpot } from "../shell/router";
import { losesSound, type Store, useEntity, useIncoming, useSelect, useStore } from "../store";
import { isTyping } from "../ui";
import { Big } from "./Big";
import { pictureOfThem } from "./cast-picture";
import { type Cut, askWriters, firstRoundId, giveIdea, makeStarters, memeIn, pickMeme, roundsOf, sourceOf, wasAsked, whyPrivate } from "./rounds";
import type { Meme } from "./meme";
import { Start } from "./Start";
import { Table } from "./Table";
import { useMoments } from "./use-moments";

/** Drop something, pick one of three, take it with you. Everything about a meme is on this one screen. */
export default function MemeRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const film = useProjectFilm(projectId);
  // The room decides what plays: three at once, or the one he picked.
  useEffect(() => film.lend(), [film]);
  const pickedId = useSpot((at) => at.cut);
  const rounds = useRounds(projectId);
  const { picked, meme, seat, setWriting } = usePicked(rounds, pickedId);
  const { isComing } = useSource(projectId);
  const mayAsk = useSelect((each) => whyPrivate(sourceOf(each, projectId)) === null);
  const { over, add, target } = useAdd(projectId);
  useFirstRound(projectId);

  const pick = (cut: Cut) => {
    pickMeme(store, projectId, cut);
    go(hrefTo({ cut: cut.id }));
  };
  const isBlank = useSelect((each) => isBlankProject(each, projectId)) && !isComing;
  const round = rounds.find((each) => picked && each.includes(picked)) ?? [];

  return (
    <div className="bench-room" data-over={over ? "" : undefined} {...target}>
      {isBlank ? (
        <Start projectId={projectId} onAdd={add} />
      ) : picked && meme ? (
        <Big key={seat} cut={picked} saved={meme} round={round} onWriting={setWriting} player={film.player} onPick={pick} onVersion={(cutId) => go(hrefTo({ cut: cutId }), { replace: true })} onBack={() => go(hrefTo({ cut: undefined, f: undefined }))} />
      ) : (
        <Table projectId={projectId} rounds={rounds} player={film.player} mayAsk={mayAsk} onPick={pick} onAdd={add} />
      )}
    </div>
  );
}

/**
 * The meme on the table, and `seat`, which stays the same when he goes on in a new version of it. While he
 * is in a line it stays there as it was, even if it is something else by now. One that he deletes goes.
 */
function usePicked(rounds: readonly Cut[][], pickedId: string | undefined) {
  const store = useStore();
  const [isWriting, setWriting] = useState(false);
  const last = useRef<{ picked: Cut; meme: Meme; seat: string }>(undefined);
  const found = rounds.flat().find(({ id }) => id === pickedId);
  const meme = found && memeIn(store, found);
  const { current: before } = last;
  if (found && meme) {
    const isSame = before && (before.picked.id === found.id || before.picked.id === found.data.parentId);
    last.current = { picked: found, meme, seat: isSame ? before.seat : found.id };
  } else if (!isWriting || before?.picked.id !== pickedId || !store.get("cut", pickedId)) last.current = undefined;
  return { ...last.current, setWriting };
}

/** Nothing to laugh at yet. */
const isBlankProject = (store: Store, projectId: string): boolean =>
  !store.get("project", projectId)?.data.idea?.trim() && !sourceOf(store, projectId) && roundsOf(store, projectId).length === 0;

function useRounds(projectId: string): Cut[][] {
  const cuts = useSelect((store) => store.list("cut", projectId));
  const assets = useSelect((store) => cuts.map((cut) => store.get("asset", cut.data.sections.flatMap((one) => (one.type === "card" ? (one.background ?? []) : one.assetId))[0])));
  const store = useStore();
  // A meme can be read once its picture is here, so a picture that arrives later counts as a change.
  return useMemo(() => roundsOf(store, projectId), [store, projectId, cuts, assets]);
}

function useSource(projectId: string) {
  const source = useSelect((store) => sourceOf(store, projectId));
  const isComing = useIncoming().some((each) => each.projectId === projectId);
  return { source, isComing };
}

/** A new picture, from anywhere on the page. It starts a round of its own. */
function useAdd(projectId: string) {
  const store = useStore();
  const add = useCallback(
    ({ files, carried }: Drop) => {
      const project = store.get("project", projectId);
      const media = files.filter(({ type }) => /^(video|image)\//.test(type));
      if (files.length > media.length) store.say("A meme needs a clip or a picture.");
      const people = carried?.kind === "character" ? carried.ids.map((id) => pictureOfThem(store, projectId, id)) : [];
      const missing = people.find((each) => "why" in each);
      if (missing) store.say(missing.why);
      const pictures = carried?.kind === "asset" ? carried.ids.map((id) => ({ id, name: store.get("asset", id)?.data.name ?? "" })) : [];
      const chosen = [...pictures, ...people.filter((each) => "id" in each)];
      if (media.length + chosen.length === 0) return;
      // Words he typed first go with it, before the page they were typed on gives way.
      const start = () => isBlankProject(store, projectId) && giveIdea(store, projectId);
      // He is done with that field himself.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (media.length > 0) start();
      for (const file of media) void store.uploads.attach(projectId, file, losesSound(file, project?.data));
      // One from another project comes here first. Until then his words wait, or the writers would start without it.
      const bring = async ({ id, name: title }: { id: string; name: string }) => {
        const own = await bringIn(store, projectId, id);
        if (own && "id" in own) return [{ assetId: own.id, title }];
        if (own) {
          start();
          void store.uploads.add([own.file], { projectId, goal: { to: "references" }, ...own.facts });
        }
        return [];
      };
      void Promise.all(chosen.map(bring)).then((brought) => {
        const own = brought.flat();
        if (own.length === 0) return;
        start();
        store.change("Use a picture", (tx) => {
          for (const each of own) tx.create("reference", { projectId, data: { ...each, borrow: "" } });
        });
      });
      go(hrefTo({ cut: undefined, f: undefined }), { replace: true });
    },
    [store, projectId],
  );
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length === 0 || (isTyping(event.target) && event.clipboardData?.getData("text"))) return;
      event.preventDefault();
      add({ files, carried: null });
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [add]);
  const { over, target } = useDropTarget(add);
  return { over, add, target };
}

/** As soon as there is something to be funny about, three options are on their way. */
function useFirstRound(projectId: string): void {
  const store = useStore();
  const project = useEntity("project", projectId);
  const { source, isComing } = useSource(projectId);
  const isPrivate = whyPrivate(source) !== null;
  const moments = useMoments(source, project?.data.fps ?? 24);
  // The writers find the moment themselves, so only words of his own wait for ours.
  const isReady = source ? Boolean(source.data.width && (!isPrivate || source.data.media === "image" || moments)) : !isComing && Boolean(project?.data.idea?.trim());
  const id = useSelect((each) => firstRoundId(each, projectId));
  const isNew = useSelect((each) => {
    if (wasAsked(each, projectId, id)) return false;
    const rounds = roundsOf(each, projectId);
    // Without a picture it is only the first round of all. A new picture always gets one.
    return source ? !rounds.flat().some(({ data }) => JSON.stringify(data.sections).includes(source.id)) : rounds.length === 0 && !wasAsked(each, projectId);
  });
  useEffect(() => {
    if (!isReady || !isNew || store.status !== "live") return;
    if (isPrivate) makeStarters(store, projectId, source, moments?.[0]);
    else askWriters(store, projectId, { source, id });
    // It asks once for each picture. The id takes care of a second page.
  }, [isReady, isNew, id, store.status]);
}
