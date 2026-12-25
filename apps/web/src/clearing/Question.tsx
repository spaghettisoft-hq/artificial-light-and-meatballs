import "./clearing.css";
import { type ReactNode, useState } from "react";
import { posterOf } from "../media";
import type { EntityOf, ExportProblem } from "../protocol";
import { pageHref } from "../shell/router";
import { same, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { FileText, Music } from "../ui/icons";
import { does } from "../ui/is";
import { sayYes } from "./answer";
import { isOnTheShelf, sortOpen, type Source } from "./sort";

type Asset = EntityOf<"asset">;
type Person = EntityOf<"character">;

type QuestionProps = {
  problems: readonly ExportProblem[];
  /** Where he is asked: before an export, or on a workspace's page. */
  title: string;
  music?: ReadonlySet<string>;
  /** The workspace the film is for. Somebody who said yes can join its cast from here. */
  workspace?: EntityOf<"brand">;
  /** Runs with every file that he said yes to. */
  onCleared?: (ids: readonly string[]) => void;
  /** It can wait, so nothing in it is lit. */
  isCalm?: boolean;
  /** Other ways out for one thing, such as another score. */
  waysOut?: (problem: ExportProblem) => ReactNode;
};

const MOST_SHOWN = 14;

/** Nobody else can say who agreed or what is ours, so only the director's own finger does. */
const only = (what: string) => does(what, { isFinal: true });

/** Everything that waits for his word, as one question. What is ours takes one press, and each source from outside one more. */
export function Question({ problems, title, music, workspace, onCleared, waysOut, isCalm = false }: QuestionProps) {
  const store = useStore();
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  /** What he left out keeps its place until he has answered for the rest. */
  const [isAnswered, setAnswered] = useState(false);
  const { friends, ours, sources, parodies, stuck } = useSelect((each) => {
    const all = sortOpen(problems, each, { ...(music && { music }) });
    const isAllOut = [...all.friends, ...all.ours].every(({ id }) => out.has(id));
    return isAnswered || isAllOut ? sortOpen(problems, each, { out, ...(music && { music }) }) : all;
  }, same);
  const isIn = ({ id }: { id: string }) => !out.has(id);
  const [ownFiles, ownPeople] = [ours.filter(isIn), friends.filter(isIn)];
  const flip = (id: string) => setOut((now) => (now.has(id) ? new Set([...now].filter((each) => each !== id)) : new Set([...now, id])));
  const say = (label: string, answer: Parameters<typeof sayYes>[2]) => {
    sayYes(store, label, answer);
    if (answer.files?.length) onCleared?.(answer.files.map(({ id }) => id));
  };
  /** Only one thing can be swapped for another. */
  const waysOutOf = ({ files }: Source) => {
    const problem = files.length === 1 ? problems.find(({ id }) => id === files[0]?.id) : undefined;
    return problem && waysOut?.(problem);
  };
  const canJoin = (person: Person) => isOnTheShelf(person) && !workspace?.data.castIds?.includes(person.id);
  const left = ours.length + friends.length - ownFiles.length - ownPeople.length;
  return (
    <section className="clearing" aria-label={title}>
      <h3>{title}</h3>
      {ours.length + friends.length > 0 && (
        <div className="clearing-ours">
          {friends.length > 0 && (
            <div>
              <p>{ownPeople.length > 0 ? peopleLine(ownPeople) : "Nobody of these said yes."}</p>
              <ul className="clearing-things">
                {friends.map((person) => (
                  <li key={person.id}>
                    <Thing name={person.data.name} isOn={isIn(person)} onFlip={() => flip(person.id)}>
                      <Face person={person} />
                    </Thing>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {ours.length > 0 && (
            <div>
              <p>{oursLine(ours)}</p>
              <Files files={ours} isIn={isIn} onFlip={flip} />
            </div>
          )}
          {ownFiles.length + ownPeople.length > 0 && (
            <Button
              {...(!isCalm && { look: "primary" })}
              {...only("Says that these files are ours, and that these people agreed")}
              onClick={() => {
                setAnswered(true);
                say("Say what is ours", { files: ownFiles, friends: ownPeople, words: "this is ours." });
              }}
            >
              {left > 0 ? "The rest is ours, use it" : "All of this is ours, use it"}
            </Button>
          )}
          <small>{left === 0 ? (friends.length > 0 ? "Somebody didn’t say yes, or something isn’t ours? Press it." : "Something isn’t ours? Press it.") : left === 1 ? "One is left out. You decide about it next." : `${left} are left out. You decide about them next.`}</small>
        </div>
      )}
      {(sources.length > 0 || parodies.length > 0 || stuck.length > 0) && (
        <ul className="clearing-others">
          {sources.map((source) => (
            <li key={source.id}>
              <Outside source={source} />
              <div>
                <Button {...only("Says that we may use this in a film for everyone")} onClick={() => say(`Say yes to ${source.title.toLowerCase()}`, { files: source.files, words: "we may use it." })}>{source.files.length === 1 ? "We may use it" : "We may use them"}</Button>
                {waysOutOf(source)}
              </div>
            </li>
          ))}
          {parodies.map((person) => (
            <li key={person.id}>
              <p>
                <Face person={person} /> <b>{person.data.name}</b> is somebody real. In a film for everyone, that is a parody you sign off.
              </p>
              <div>
                <Button {...only(`Signs off that this parody of ${person.data.name} may be shown`)} onClick={() => say(`Sign off ${person.data.name}`, { parodies: [person], words: "" })}>Sign off {person.data.name}</Button>
                {workspace && canJoin(person) && (
                  <BareButton type="button" {...only(`Says that ${person.data.name} agreed to be shown`)} onClick={() => say(`Put ${person.data.name} in ${workspace.data.name}’s cast`, { friends: [person], joining: workspace, words: "" })}>
                    They said yes, and they’re in {workspace.data.name}’s cast
                  </BareButton>
                )}
                <a href={pageHref("cast", person.id)}>Open {person.data.name}</a>
              </div>
            </li>
          ))}
          {stuck.map((problem) => (
            <li key={`${problem.code}/${problem.id}`}>
              <p>{problem.message}</p>
              <div>{waysOut?.(problem)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One thing of his. A press takes it out of the answer, and another puts it back. What the answer is about is the director's to say, too. */
function Thing({ name, isOn, onFlip, children }: { name: string; isOn: boolean; onFlip: () => void; children: ReactNode }) {
  return (
    <BareButton type="button" className="clearing-thing" {...only(isOn ? `Leaves ${name} out of what is ours or agreed` : `Puts ${name} back into what is ours or agreed`)} role="checkbox" aria-checked={isOn} aria-label={name} data-tip={isOn ? `${name}. Press to leave it out` : `${name} is left out`} onClick={onFlip}>
      {children}
    </BareButton>
  );
}

function Files({ files, isIn, onFlip }: { files: readonly Asset[]; isIn: (file: Asset) => boolean; onFlip: (id: string) => void }) {
  const [isAll, setAll] = useState(false);
  const shown = isAll || files.length <= MOST_SHOWN + 1 ? files : files.slice(0, MOST_SHOWN);
  return (
    <ul className="clearing-things">
      {shown.map((file) => (
        <li key={file.id}>
          <Thing name={file.data.name} isOn={isIn(file)} onFlip={() => onFlip(file.id)}>
            <Picture file={file} />
          </Thing>
        </li>
      ))}
      {shown.length < files.length && (
        <li>
          <BareButton type="button" className="clearing-more" aria-label={`Show ${files.length - shown.length} more`} onClick={() => setAll(true)}>
            +{files.length - shown.length}
          </BareButton>
        </li>
      )}
    </ul>
  );
}

function Picture({ file: { data } }: { file: Asset }) {
  const poster = posterOf(data);
  if (poster) return <img src={poster} alt="" draggable={false} loading="lazy" />;
  return data.media === "audio" ? <Music /> : <FileText />;
}

function Face({ person: { data } }: { person: Person }) {
  const poster = useSelect((store) => {
    const front = data.sheet?.find(({ place, assetId }) => place === "front" && assetId)?.assetId;
    for (const id of [front, ...data.referenceAssetIds]) {
      const asset = store.get("asset", id)?.data;
      const found = asset && posterOf(asset);
      if (found) return found;
    }
    return null;
  });
  return <span className="clearing-face">{poster ? <img src={poster} alt="" draggable={false} /> : <b aria-hidden="true">{data.name.slice(0, 1)}</b>}</span>;
}

function Outside({ source: { title, files } }: { source: Source }) {
  const names = files.slice(0, 3).map(({ data }) => `“${data.name}”`);
  const more = files.length - names.length;
  return (
    <p>
      <b>{title}</b> {listed(more > 0 ? [...names, `${more} more`] : names)}
    </p>
  );
}

export const listed = (all: readonly string[]): string => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);

const peopleLine = (people: readonly Person[]): string => {
  const names = listed(people.map(({ data }) => data.name));
  return people.length === 1 ? `${names} is a friend’s character, and they said yes.` : `${names} are friends’ characters, and they said yes.`;
};

function oursLine(files: readonly Asset[]): string {
  const count = (media: string, one: string, many: string) => {
    const found = files.filter(({ data }) => (media === "picture" ? data.media === "image" || data.media === "document" : data.media === media)).length;
    return found === 0 ? [] : [`${found} ${found === 1 ? one : many}`];
  };
  return `${listed([...count("picture", "picture", "pictures"), ...count("video", "clip", "clips"), ...count("audio", "sound", "sounds")])} made for us.`;
}
