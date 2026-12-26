import { type MouseEvent, useMemo, useState } from "react";
import type { Desk } from "../cut/desk";
import { type Cut, lengthOf } from "../cut/edit/shots";
import { familyOf, isShort, labelOf, nextShortName, shortOf } from "../cut/family/names";
import { makeShort, type Range, rangeIn, sceneSpans, suggestShorts } from "../cut/family/shorts";
import { useEdit } from "../cut/use-desk";
import { useCommands } from "../shell/commands";
import { hrefTo, moveTo } from "../shell/router";
import { useSelect, useStore } from "../store";
import { formatLength } from "../story/length";
import { Button, Timecode } from "../ui";
import { BareButton } from "../ui/Button";
import { is } from "../ui/is";

type ShortsPanelProps = { desk: Desk; cut: Cut; cuts: readonly Cut[]; onCut: (id: string) => void; /** On a phone he picks a Short that is there and gets its files. */ canMake: boolean };

/** The film's Shorts, and what it takes to make another: a part he marks himself, or one that is suggested. The film stays as it is. */
export function ShortsPanel({ desk, cut, cuts, onCut, canMake }: ShortsPanelProps) {
  const [film = cut, ...versions] = familyOf(cut, cuts);
  const shorts = versions.filter(isShort);
  // A Short is taken from the film, and not from another Short.
  const hasHands = canMake && !isShort(cut);
  if (!hasHands && shorts.length === 0) return null;
  return (
    <section className="shorts" aria-label="Shorts and clips">
      <h3>Shorts and clips</h3>
      {shorts.length > 0 && (
        <ul className="shorts-made" aria-label="Shorts of this film">
          {shorts.map((each) => (
            <li key={each.id} {...is("cut", each.id)}>
              <BareButton type="button" aria-pressed={each.id === cut.id} data-tip={labelOf(each, film)} onClick={() => onCut(each.id)}>
                <span>{each.data.name}</span>
                <span className="data">{formatLength(lengthOf(each.data), each.data.format.fps)}</span>
              </BareButton>
            </li>
          ))}
        </ul>
      )}
      {hasHands && <Extractor key={cut.id} desk={desk} cut={cut} cuts={cuts} />}
    </section>
  );
}

function Extractor({ desk, cut, cuts }: Pick<ShortsPanelProps, "desk" | "cut" | "cuts">) {
  const store = useStore();
  const edit = useEdit(desk) ?? cut.data;
  const { fps } = desk;
  const [marked, setMarked] = useState<Range | null>(null);
  const [isAsked, setAsked] = useState(false);
  const range = marked && rangeIn(edit, marked);
  const scenes = useMemo(() => sceneSpans(edit), [edit]);
  const titles = useSelect((each) => scenes.map(({ id }) => each.get("scene", id)?.data.title || "A card"));
  const suggestions = useMemo(() => (isAsked ? suggestShorts(edit, fps) : []), [isAsked, edit, fps]);
  /** What he would call the part: its scene, or the first and the last of them. */
  const titleOf = (part: Range): string => {
    const shown = scenes.flatMap((scene, index) => (scene.fromFrame < part.toFrame && part.fromFrame < scene.toFrame ? [titles[index] ?? ""] : []));
    const [first = "", last = first] = [shown[0], shown.at(-1)];
    return first === last ? first : `${first} to ${last}`;
  };

  // The frame on the stage is in the Short, at both ends.
  const setStart = () => {
    const { frame } = desk.player;
    setMarked((now) => ({ fromFrame: frame, toFrame: now && now.toFrame > frame ? now.toFrame : lengthOf(edit) }));
  };
  const setEnd = () => {
    const { frame } = desk.player;
    setMarked((now) => ({ fromFrame: now && now.fromFrame <= frame ? now.fromFrame : 0, toFrame: frame + 1 }));
  };
  const pickScene = (scene: Range, event: MouseEvent) => {
    const from = event.shiftKey && range ? range : scene;
    setMarked({ fromFrame: Math.min(from.fromFrame, scene.fromFrame), toFrame: Math.max(from.toFrame, scene.toFrame) });
    desk.player.pause();
    desk.player.seek(Math.min(from.fromFrame, scene.fromFrame));
  };
  const make = (part: Range) => {
    // What he did a moment ago is in it, and an approved cut may have gone on as the next one.
    desk.flush();
    const master = desk.cut;
    const all = store.list("cut", cut.projectId ?? "");
    const known = master && shortOf(master, part, all);
    const id = known?.id ?? (master && makeShort(store, master, { ...part, name: `${nextShortName(all)}, ${titleOf(part)}` }));
    // From its first frame, wherever he was in the film.
    if (id) moveTo({ cut: id, f: 0 });
  };
  const known = range && shortOf(cut, range, cuts);
  useCommands([
    { id: "short-start", title: "Start the Short on this frame", group: "Publishing", words: "clip in mark begin", run: setStart },
    { id: "short-end", title: "End the Short on this frame", group: "Publishing", words: "clip out mark stop", run: setEnd },
    { id: "short-suggest", title: "Suggest 3 Shorts", group: "Publishing", words: "clip extract tiktok reels best parts", run: () => setAsked(true) },
    ...(range && !known ? [{ id: "short-make", title: "Create 9:16 Short", group: "Publishing", words: "clip extract tiktok reels vertical", run: () => make(range) }] : []),
  ]);
  return (
    <>
      {!isAsked && (
        <Button look="quiet" className="shorts-suggest" onClick={() => setAsked(true)}>
          Suggest 3 Shorts
        </Button>
      )}
      {isAsked && suggestions.length === 0 && <p>There is nothing to suggest in so short a film.</p>}
      {suggestions.length > 0 && (
        <ul className="shorts-suggested" aria-label="Suggested Shorts">
          {suggestions.map((each) => {
            const there = shortOf(cut, each, cuts);
            const title = titleOf(each);
            return (
              <li key={`${each.fromFrame}/${each.toFrame}`} aria-label={title}>
                <b>{title}</b>
                <Times range={each} fps={fps} cutId={cut.id} />
                <p>{each.reason}</p>
                <Button aria-label={there ? `Open ${there.data.name}` : `Make Short of ${title}`} onClick={() => make(each)}>
                  {there ? "Open" : "Make Short"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <ul className="shorts-scenes" aria-label="Scenes to take">
        {scenes.map((scene, index) => (
          <li key={`${scene.id}/${scene.fromFrame}`}>
            <BareButton
              type="button"
              aria-pressed={range !== null && range.fromFrame <= scene.fromFrame && range.toFrame >= scene.toFrame}
              data-tip={`${formatLength(scene.toFrame - scene.fromFrame, fps)} long. Hold Shift to take several`}
              onClick={(event) => pickScene(scene, event)}
            >
              {titles[index]}
            </BareButton>
          </li>
        ))}
      </ul>
      <div className="shorts-range">
        <Button onClick={setStart}>Set start</Button>
        <Button onClick={setEnd}>Set end</Button>
        {range ? <Times range={range} fps={fps} cutId={cut.id} /> : <p>Press a scene, or set both on the frame you see.</p>}
        <Button disabled={!range} onClick={() => range && make(range)}>
          {known ? `Open ${known.data.name}` : "Create 9:16 Short"}
        </Button>
      </div>
    </>
  );
}

/** Its first and its last frame, each a link to it, and how long it is. */
function Times({ range: { fromFrame, toFrame }, fps, cutId }: { range: Range; fps: number; cutId: string }) {
  const at = (frame: number) => <Timecode frame={frame} fps={fps} href={hrefTo({ cut: cutId, f: frame })} />;
  return (
    <p className="shorts-times">
      {at(fromFrame)} to {at(toFrame - 1)} <span>{((toFrame - fromFrame) / fps).toFixed(1)}s</span>
    </p>
  );
}
