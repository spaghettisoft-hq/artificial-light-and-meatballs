import { Fragment, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { DataOf, EntityOf, PatchOf } from "../protocol";
import type { Product } from "../products/products";
import { kept } from "../shell/kept";
import { EditableText } from "../shell/EditableText";
import { useKitJob } from "../kit/use-kit-job";
import { pageHref } from "../shell/router";
import { BareButton } from "../ui/Button";
import { Colors } from "./Colors";
import { Company } from "./Company";
import { type Chapter, Contents } from "./Contents";
import { Ends } from "./Ends";
import { Films } from "./Films";
import { Logos } from "./Logos";
import { LookPictures } from "./LookPictures";
import { Offers, openOffers } from "./Offers";
import { ProductPictures } from "./ProductPictures";
import { Proof } from "./Proof";
import { Sounds } from "./Sounds";
import { Start } from "./Start";
import { Taglines } from "./Taglines";
import { Tone } from "./Tone";
import { Type } from "./Type";
import { WordList } from "./WordList";
import type { Writer } from "./writer";

export type KitProps = {
  kit: EntityOf<"brand">;
  /** An older version is for looking at. */
  readOnly: boolean;
  /** Changes this kit, or makes the next version when a project depends on this one. Returns the version it changed. */
  write: (label: string, patch: PatchOf<"brand">) => string;
};

type Data = DataOf<"brand">;
const isSaidIn = (draft: Partial<Data>): boolean => Object.keys(draft).length > 0;
const some = (list: readonly unknown[] | undefined): boolean => (list?.length ?? 0) > 0;

/**
 * Every part a kit can have, in the order of the book. `add` is what the sentence at its end calls it, `chapter`
 * its name in the contents, and `at` where he writes when he opens it.
 */
const PARTS = {
  logo: { add: "a logo for films", chapter: "Logo", at: "logos", has: (data: Data) => some(data.logoAssetIds) },
  colors: { add: "colors", chapter: "Color", at: "colors", has: (data: Data) => some(data.colors) },
  type: { add: "type", chapter: "Type", at: "type", has: (data: Data) => some(data.fonts) },
  look: { add: "a look for its projects", chapter: "Look", at: "look", has: (data: Data) => Boolean(data.look) || some(data.lookAssetIds) },
  product: { add: "what it is", chapter: "What it is", at: "product", has: (data: Data) => Boolean(data.product) || some(data.productAssetIds) },
  voice: { add: "a voice", chapter: "Voice", at: "voice", has: (data: Data) => data.voice !== "" },
  humor: { add: "what’s funny here", chapter: "Funny", at: "humor", has: (data: Data) => Boolean(data.humor) },
  serious: { add: "when it’s serious", chapter: "Serious", at: "serious", has: (data: Data) => Boolean(data.serious) },
  tone: { add: "a rating", chapter: "Rating", at: "tone", has: (data: Data) => Boolean(data.tone?.rating ?? data.tone?.swearing) || some(data.tone?.never) },
  taglines: { add: "a tagline", chapter: "Taglines", at: "taglines", has: (data: Data) => some(data.taglines) },
  claims: { add: "what it may say", chapter: "Words", at: "words", has: (data: Data) => some(data.claims) },
  banned: { add: "what it never says", chapter: "Words", at: "words > :last-child", has: (data: Data) => some(data.bannedWords) },
  end: { add: "an intro or an outro", chapter: "Intro and outro", at: "end", has: (data: Data) => some(data.endCards) || Boolean(data.intro ?? data.outro) },
  sound: { add: "a sound", chapter: "Sound", at: "sounds", has: (data: Data) => some(data.sonicAssetIds) },
  cast: { add: "its cast", chapter: "Cast", at: "cast", has: (data: Data) => some(data.castIds) },
  places: { add: "its places", chapter: "Places", at: "places", has: (data: Data) => some(data.placeIds) },
};
type Part = keyof typeof PARTS;
const ALL = Object.keys(PARTS) as Part[];

type KitPageProps = {
  product: Product;
  writer: Writer;
  page: RefObject<HTMLElement | null>;
  /** What the page has before the kit, such as its projects. */
  before?: readonly Chapter[];
  /** Nothing is made for it yet. */
  isEmpty?: boolean;
  /** Goes behind the intro and the outro, or where they would be. */
  afterEnds?: ReactNode;
  children?: ReactNode;
};

/** What a workspace looks like, sounds like and would never say, as a book. Every part is edited where it is. */
export function Kit({ product, writer, page, before = [], isEmpty = false, afterEnds, children }: KitPageProps) {
  const { into, ...parts } = writer;
  const { kit, readOnly, write } = parts;
  const { id, data } = kit;
  const newest = product.kit;
  /** What he opened to fill in. */
  const [opened, setOpened] = useState<readonly Part[]>([]);
  const book = useRef<HTMLElement>(null);
  // What was there stays while he is on the page, or emptying a line would take it away under his caret.
  const [seen] = useState(() => new Set<Part>());
  for (const part of ALL) if (!readOnly && (PARTS[part].has(data) || opened.includes(part))) seen.add(part);
  // An older version has what it had, and nothing that came later.
  const has = (part: Part) => (readOnly ? PARTS[part].has(data) : seen.has(part));
  const last = opened.at(-1);
  // He opened it to write in it.
  useEffect(() => {
    if (last) book.current?.querySelector<HTMLElement>(`.kit-${PARTS[last].at} :is(textarea, input, button)`)?.focus();
  }, [last]);
  const names = new Map(ALL.filter(has).map((part) => [part === "banned" ? "claims" : part, PARTS[part].chapter]));
  const chapters = [...before, ...[...names].map(([part, name]) => ({ id: part, name }))];
  const words = { ...parts, into };
  const { job, start: draftIt, isGoing, problem } = useKitJob("kit", product.id);
  const draft = (job?.data.result?.draft ?? {}) as Partial<Data>;
  const isBare = !readOnly && !data.look && !data.voice && !data.humor && !data.serious && !some(data.taglines);
  // It stays while he fills in a page himself, or everything under his caret would jump.
  const [wasBare] = useState(isBare);
  // So does the draft while he goes through it part by part.
  const turnedDown = (job && kept(`kit.offers.${job.id}`))?.split(",") ?? [];
  const isStart = isBare || (wasBare && !readOnly && (opened.length > 0 || openOffers(data, draft, turnedDown).length > 0));
  // What it is has its own place there.
  const missing = ALL.filter((part) => !has(part) && !(isStart && part === "product"));
  const offers = job && !readOnly && <Offers key={job.id} jobId={job.id} data={data} draft={draft} write={write} />;
  const start = isStart && (
    <div className="kit-first">
      <Start product={product} writer={writer} isGoing={isGoing} hasDraft={isSaidIn(draft)} hasWork={!isEmpty} onDraft={() => void draftIt()} />
      {problem && <p className="kit-problem">{problem}</p>}
      {offers}
    </div>
  );

  return (
    <>
      <Contents chapters={chapters} page={page} />
      {/* With nothing made for it yet, there is only one thing to do here. */}
      {isEmpty && start}
      {children}
      <article ref={book} className="kit" data-read-only={readOnly ? "" : undefined}>
        {readOnly && (
          <p className="kit-old">
            This is how it was. <a href={pageHref("products", product.id)}>See version {newest.data.version}</a>
          </p>
        )}
        <Films family={product.versions} />
        {!isEmpty && start}
        {has("logo") && <div data-chapter="logo"><Logos {...parts} /></div>}
        {has("colors") && <div data-chapter="colors"><Colors {...parts} /></div>}
        {has("type") && <div data-chapter="type"><Type {...parts} /></div>}
        {has("look") && (
          <Words {...words} field="look" title="Look" placeholder="What everything in its projects looks like and is made of">
            <LookPictures {...parts} />
            {!readOnly && <Proof productId={product.id} />}
          </Words>
        )}
        {has("product") && !isStart && (
          <Words {...words} field="product" title="What it is" placeholder="What it is, how somebody uses it, and what it looks like in a hand">
            <ProductPictures {...parts} />
          </Words>
        )}
        {has("voice") && <Words {...words} field="voice" title="Voice" placeholder="How it talks, as if describing a friend" />}
        {(has("humor") || has("serious")) && (
          <div className="kit-pair">
            {has("humor") && <Words {...words} field="humor" title="What’s funny here" placeholder="What is funny here, what never is, and two or three lines that got it right" />}
            {has("serious") && <Words {...words} field="serious" title="When it’s serious" placeholder="When nobody makes a joke, and what is never made fun of" />}
          </div>
        )}
        {has("tone") && (
          <section className="kit-tone" data-chapter="tone" aria-labelledby="kit-tone">
            <h2 id="kit-tone">How far it goes</h2>
            <Tone name={`kit.${id}`} tone={data.tone ?? {}} readOnly={readOnly} onChange={(label, tone) => write(label, { tone })} />
          </section>
        )}
        {has("taglines") && (
          <section className="kit-taglines" data-chapter="taglines" aria-labelledby="kit-taglines">
            <h2 id="kit-taglines">Taglines</h2>
            <Taglines name={`kit.${id}`} kit={kit} lines={data.taglines ?? []} readOnly={readOnly} onChange={(label, taglines) => write(label, { taglines })} />
          </section>
        )}
        {(has("claims") || has("banned")) && (
          <div className="kit-words" data-chapter="claims">
            {has("claims") && <WordList {...parts} field="claims" title="May say" adding="Add an approved claim" empty="Nothing approved yet" />}
            {has("banned") && <WordList {...parts} field="bannedWords" title="Never says" adding="Add a word to ban" empty="Nothing banned yet" />}
          </div>
        )}
        {has("end") && <div data-chapter="end"><Ends {...parts} /></div>}
        {afterEnds}
        {has("sound") && <div data-chapter="sound"><Sounds {...parts} /></div>}
        {has("cast") && (
          <section className="kit-cast" data-chapter="cast" aria-labelledby="kit-cast">
            <h2 id="kit-cast">Its cast</h2>
            <Company kind="character" ids={data.castIds ?? []} readOnly={readOnly} onChange={(label, castIds) => write(label, { castIds })} />
          </section>
        )}
        {has("places") && (
          <section className="kit-places" data-chapter="places" aria-labelledby="kit-places">
            <h2 id="kit-places">Its places</h2>
            <Company kind="set" ids={data.placeIds ?? []} readOnly={readOnly} onChange={(label, placeIds) => write(label, { placeIds })} />
          </section>
        )}
        {!isStart && offers}
        {!readOnly && missing.length > 0 && (
          <p className="kit-missing">
            Add{" "}
            {missing.map((part, index) => (
              <Fragment key={part}>
                {index > 0 && (index === missing.length - 1 ? " or " : ", ")}
                <BareButton type="button" className="ask-word" onClick={() => setOpened([...opened, part])}>
                  {PARTS[part].add}
                </BareButton>
              </Fragment>
            ))}
            .
            {!isStart && (
              <>
                {" "}
                {isGoing ? "ALM is writing a first draft." : <>Or let <BareButton type="button" className="ask-word" onClick={() => void draftIt()}>ALM draft it</BareButton>.</>} {problem}
              </>
            )}
          </p>
        )}
      </article>
    </>
  );
}

type WordsProps = Pick<Writer, "kit" | "readOnly" | "into"> & { field: "voice" | "product" | "humor" | "serious" | "look"; title: string; placeholder: string; children?: ReactNode };

/** One text of the kit. Every writer gets all of them. */
function Words({ kit: { id }, readOnly, field, title, placeholder, into, children }: WordsProps) {
  return (
    <section className={`kit-${field}`} data-chapter={field} aria-labelledby={`kit-${field}`}>
      <h2 id={`kit-${field}`}>{title}</h2>
      <EditableText kind="brand" id={id} field={field} label={title} placeholder={placeholder} multiline readOnly={readOnly} into={into} />
      {children}
    </section>
  );
}
