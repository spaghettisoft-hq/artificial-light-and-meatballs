import { useSelect, useStore } from "../../store";
import { Button } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Check } from "../../ui/icons";
import type { Desk } from "../desk";
import type { Cut, Edit } from "../edit/shots";
import { formatLength } from "../../story/length";
import { useEdit } from "../use-desk";
import { type News as Changes, shaped } from "./child";
import { editionsOf, isReshaped, isShort } from "./names";
import { blocksOf, bringBack, filling, without } from "./scenes";
import { settleNews } from "./take-news";
import { useNews } from "./use-news";

/** Says that the parent has moved on, and takes over what changed if he wants it. */
export function News({ cut, cuts, onCut }: { cut: Cut; cuts: readonly Cut[]; onCut: (id: string) => void }) {
  const news = useNews(cut, cuts);
  return news && <Offer cut={cut} news={news} onCut={onCut} />;
}

function Offer({ cut, news, onCut }: { cut: Cut; news: Changes; onCut: (id: string) => void }) {
  const store = useStore();
  const { newest, changed, added, removed, music, isReordered, hasNewMix } = news;
  const titles = useSelect((each) => [...changed, ...added, ...removed].map((id) => each.get("scene", id)?.data.title || "a card"));
  const things = [...new Set(titles), ...(isReordered ? ["the order of the scenes"] : []), ...(music.length > 0 ? ["the music"] : []), ...(hasNewMix ? ["the mix"] : [])];
  const list = things.length > 3 ? `${things.slice(0, 2).join(", ")} and ${things.length - 2} more` : things.join(", ").replace(/, ([^,]*)$/u, " and $1");
  return (
    <div className="family-news" role="status">
      <p>
        {newest.data.name} has something new: {list}.
      </p>
      <div>
        <Button onClick={() => onCut(settleNews(store, cut, news, true))}>Take it</Button>
        {/* What is approved can't change, and that includes what it has seen. */}
        {cut.data.status !== "approved" && (
          <Button look="quiet" onClick={() => settleNews(store, cut, news, false)}>
            Leave this one
          </Button>
        )}
      </div>
    </div>
  );
}

/** For a shorter version of the whole film, and not for a Short: every scene of its parent. A press takes one out or brings it back, and the length says how close it is. */
export function Shorter({ desk, cut, cuts }: { desk: Desk; cut: Cut; cuts: readonly Cut[] }) {
  const store = useStore();
  const { targetFrames, format } = cut.data;
  const film = editionsOf(cut, cuts).at(-1);
  if (!targetFrames || !film || isShort(cut)) return null;
  const parent = isReshaped(cut, film) ? filling({ ...film.data, sections: shaped(store, cut.projectId, film.data.sections, format) }) : film.data;
  return <Scenes desk={desk} parent={parent} frames={targetFrames} />;
}

function Scenes({ desk, parent, frames: wanted }: { desk: Desk; parent: Edit; frames: number }) {
  const edit = useEdit(desk);
  const { fps } = desk;
  const blocks = blocksOf(parent);
  const kept = new Map((edit ? blocksOf(edit) : []).map((block) => [block.id, block.frames]));
  const titles = useSelect((each) => blocks.map(({ id }) => each.get("scene", id)?.data.title ?? ""));
  const length = [...kept.values()].reduce((sum, frames) => sum + frames, 0);
  const over = length - wanted;
  const flip = (id: string, title: string) => {
    const isIn = kept.has(id);
    desk.change(isIn ? `Leave out ${title}` : `Bring back ${title}`, (now) => (isIn ? (kept.size > 1 ? without(now, id) : now) : bringBack(now, parent, id)));
  };
  return (
    <section className="shorter" aria-label="Scenes in this version">
      <header>
        <h3>Scenes</h3>
        <span className="data" data-over={over > 0 ? "" : undefined}>
          {formatLength(length, fps)} of {formatLength(wanted, fps)}
        </span>
      </header>
      <ul>
        {blocks.map(({ id, frames }, index) => {
          const title = titles[index] || "A card";
          return (
            <li key={id}>
              <BareButton type="button" role="checkbox" aria-checked={kept.has(id)} onClick={() => flip(id, title)}>
                <Check />
                <span>{title}</span>
                <span className="data">{((kept.get(id) ?? frames) / fps).toFixed(1)}s</span>
              </BareButton>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
