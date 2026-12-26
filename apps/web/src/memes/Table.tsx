import { useEffect, useMemo, useRef } from "react";
import { useWork } from "../crew/jobs";
import { filmFromCut } from "../film";
import { type Drop, fullOf } from "../media";
import { useShared } from "../motion";
import { type FilmPlayer, usePlayerKeys } from "../player";
import { useCommands } from "../shell/commands";
import { useIncoming, useSelect, useStore } from "../store";
import { Button, InlineText } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus } from "../ui/icons";
import { type Meme, ratioOf, withHints, wordsOf } from "./meme";
import { Playing, Still, useMemeFilm } from "./Pictures";
import { useCarriedCaret } from "./carried-caret";
import { FromLibrary } from "./FromLibrary";
import { repeated } from "./repeat";
import { keepWords, takeWords, useWords } from "./words-draft";
import { askWriters, type Cut, hasOptions, isRound, memeIn, sourceOf, stillToCome, whyPrivate, whyUnusable } from "./rounds";

type TableProps = {
  projectId: string;
  /** Newest first. */
  rounds: readonly Cut[][];
  player: FilmPlayer;
  mayAsk: boolean;
  onPick: (cut: Cut) => void;
  /** Another picture to be funny about, which starts a round of its own. */
  onAdd: (drop: Drop) => void;
};

/** Three to choose from, all playing. Ones from before wait underneath. */
export function Table({ projectId, rounds, player, mayAsk, onPick, onAdd }: TableProps) {
  const round = useWork("crew", projectId).findLast(isRound);
  const waiting = useSelect((store) => stillToCome(store, projectId, round));
  // Until the first of the new ones lands, there are three to wait for.
  const isWaitingForAll = waiting === 3 || rounds.length === 0;
  const [now = [], ...before] = isWaitingForAll ? [[], ...rounds] : rounds;
  const unusable = useSelect((store) => whyUnusable(store, projectId, sourceOf(store, projectId)));
  const why = useSelect((store) => whyPrivate(sourceOf(store, projectId)));
  const refused = round?.status === "failed" && !hasOptions(round, rounds.flat()) ? round.error : undefined;
  const failed = unusable ?? refused;
  const ghosts = failed && rounds.length === 0 ? 0 : rounds.length === 0 ? 3 : waiting;
  const longest = Math.max(0, ...now.map(framesOf));
  usePlaying(player, now);
  usePlayerKeys(player);
  useCommands(now.slice(0, 9).map((cut, index) => ({ id: `meme-${index + 1}`, title: `Pick number ${index + 1}`, group: "Memes", keys: String(index + 1), run: () => onPick(cut) })));

  return (
    <div className="bench-table">
      <h2 className="sr-only">Pick one</h2>
      <ul className="bench-wall">
        {now.map((cut) => (
          <Option key={cut.id} cut={cut} frames={longest} player={player} onPick={() => onPick(cut)} />
        ))}
        {Array.from({ length: ghosts }, (_, index) => (
          <Ghost key={`ghost-${index}`} projectId={projectId} place={now.length + index} />
        ))}
      </ul>
      {failed && (
        <p className="meme-line" role="alert">
          {failed} {unusable && "Drop another one anywhere on this page."}
        </p>
      )}
      <More projectId={projectId} mayAsk={mayAsk && !unusable} why={unusable ? undefined : why} isBusy={ghosts > 0} step={round?.progress?.message} />
      <FromLibrary projectId={projectId} onAdd={onAdd}>
        Library or cast
      </FromLibrary>
      {before.length > 0 && (
        <ul className="meme-before" aria-label="From before">
          {before.flat().map((cut) => (
            <Small key={cut.id} cut={cut} onPick={() => onPick(cut)} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The longest one keeps time, so nothing is cut short, and nobody hears three at once. */
function usePlaying(player: FilmPlayer, cuts: readonly Cut[]): void {
  const store = useStore();
  const lead = cuts.reduce<Cut | undefined>((most, cut) => (framesOf(cut) > framesOf(most) ? cut : most), undefined);
  const isMoving = cuts.some((cut) => memeIn(store, cut)?.picture?.media === "video");
  const film = useMemo(() => lead && filmFromCut(lead, store.list("asset")), [lead, store]);
  useEffect(() => {
    if (!film) return;
    player.setMuted(true);
    player.setFilm(film);
    if (!isMoving) return;
    player.loop({ at: 0, frames: film.frames });
    player.play();
  }, [player, film, isMoving]);
}

const framesOf = (cut: Cut | undefined): number => cut?.data.sections.reduce((sum, { frames }) => sum + frames, 0) ?? 0;

/** `frames` is how long all of them play for, over and over. */
type OptionProps = { cut: Cut; frames: number; player: FilmPlayer; onPick: () => void };

function Option(props: OptionProps) {
  const store = useStore();
  const meme = memeIn(store, props.cut);
  return meme ? <Shown {...props} meme={meme} /> : null;
}

function Shown({ cut, meme, frames, player, onPick }: OptionProps & { meme: Meme }) {
  const once = useMemeFilm(cut, withHints(meme));
  const film = useMemo(() => repeated(once, frames), [once, frames]);
  const ratio = ratioOf(meme);
  const share = useShared(`meme:${cut.id}`, ratio);
  const words = wordsOf(meme);
  return (
    <li>
      <BareButton ref={share} type="button" className="bench-tile" style={{ "--ratio": ratio }} aria-label={words || "Write on this one"} onClick={onPick}>
        <Playing player={player} film={film} />
      </BareButton>
    </li>
  );
}

export function Small({ cut, onPick, isHere = false }: { cut: Cut; onPick: () => void; isHere?: boolean }) {
  const store = useStore();
  const meme = memeIn(store, cut);
  if (!meme) return null;
  return (
    <li>
      <BareButton type="button" className="bench-small" style={{ "--ratio": ratioOf(meme) }} aria-label={wordsOf(meme) || "Without words"} aria-current={isHere ? "true" : undefined} onClick={onPick}>
        <Still meme={meme} />
      </BareButton>
    </li>
  );
}

/** His picture is there at once, with room for the words that are being written. */
function Ghost({ projectId, place }: { projectId: string; place: number }) {
  const incoming = useIncoming().find((each) => each.projectId === projectId);
  const source = useSelect((store) => sourceOf(store, projectId));
  const store = useStore();
  const address = incoming?.picture ?? (source && (store.uploads.localPicture(source.id) ?? fullOf(source.data)));
  const isClip = (incoming?.mime ?? source?.data.mime ?? "").startsWith("video/");
  return (
    <li>
      <div className="meme-ghost" data-place={place} data-empty={address ? undefined : ""}>
        {address && (isClip ? <video src={address} muted playsInline autoPlay loop aria-hidden="true" /> : <img src={address} alt="" />)}
        <span className="meme-writing" aria-hidden="true">
          <i />
          <i />
        </span>
      </div>
    </li>
  );
}

type MoreProps = {
  projectId: string;
  mayAsk: boolean;
  /** Why nobody may be asked, if there is something to say about it. */
  why?: string | null | undefined;
  isBusy: boolean;
  step: string | undefined;
};

/** Another round, as it is or with a nudge. */
function More({ projectId, mayAsk, why, isBusy, step }: MoreProps) {
  const store = useStore();
  const wish = useWords(projectId);
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useCarriedCaret(field);
  const isOpen = mayAsk && !isBusy;
  const ask = () => {
    if (!isOpen) return;
    field.current?.blur();
    askWriters(store, projectId, { source: sourceOf(store, projectId), wish: takeWords(projectId) });
  };
  useCommands(mayAsk ? [{ id: "meme-more", title: "Three more", group: "Memes", words: "another round again writers", keys: "r", run: ask }] : []);
  return (
    <div className="meme-more" data-alone={isOpen ? undefined : ""}>
      {isOpen ? (
        <Button icon={<Plus />} onClick={ask}>
          Three more
        </Button>
      ) : (
        <p className="meme-line" role="status">
          {isBusy ? (step ?? "Getting it ready") : why}
        </p>
      )}
      {/* Words he has typed stay in front of him, whatever else is going on. */}
      {(isOpen || wish || caret.isIn) && (
        <span className="meme-unsent" data-own-undo="">
          <InlineText ref={field} onFocus={caret.enter} onBlur={caret.leave} className="meme-wish" label="What should the next ones be like" placeholder="Meaner, about my boss, in Spanish" value={wish} onChange={(words) => keepWords(projectId, words)} onSubmit={ask} />
        </span>
      )}
    </div>
  );
}
