import { defineRegistry } from "@json-render/react";
import { Component, type ReactNode, useMemo } from "react";
import { findVoice } from "../cast/voices";
import { difference } from "../cards/diff";
import { posterOf } from "../media";
import { shotTitle, type Take, takeInFilm } from "../production/read";
import { pickTake } from "../production/shots";
import { providerName } from "../production/standing";
import { countOf } from "../production/booking";
import { credits } from "../protocol";
import { go, pageHref, projectHref } from "../shell/router";
import { same, useEntity, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { Check } from "../ui/icons";
import { type CardProps, catalog } from "./catalog";
import { quotedIn } from "./quote";
import { useReview } from "./Review";

/** Money in words a model wrote. Only the store says what something costs. */
const MONEY = /[$€£¥]|\b(?:credits?|dollars?|bucks?|cents?|euros?|pounds?|usd|eur|gbp|free)\b/i;
/** What he wrote on a card, unless it is about money. */
const said = (text: string | undefined): string | undefined => (text && !MONEY.test(text) ? text : undefined);
/** Next to a price any number reads like one. */
const saidByPrice = (text: string | undefined): string | undefined => (text && !/\p{N}/u.test(text) ? said(text) : undefined);

function Frame({ label, title, children }: { label: string; title?: string | undefined; children: ReactNode }) {
  return (
    <section className="genui-card" aria-label={label}>
      <h3>{title || label}</h3>
      {children}
    </section>
  );
}

const Gone = ({ children }: { children: string }) => <p className="genui-quiet">{children}</p>;

/** As many as Production has side by side. */
const MOST = 4;

function TakeComparison({ shotId, takeIds, caption }: CardProps<"TakeComparison">) {
  const shot = useEntity("shot", shotId);
  const title = useSelect((store) => (shot ? shotTitle(store, shot) : undefined));
  const takes = useSelect((store) => [...new Set(takeIds)].flatMap((id) => store.get("take", id) ?? []).filter(({ data }) => data.shotId === shotId).slice(0, MOST));
  const inFilm = useSelect((store) => shot && takeInFilm(store, shot)?.id);
  if (!shot || takes.length === 0) return <Frame label="Takes"><Gone>These takes aren’t here any more.</Gone></Frame>;
  return (
    <Frame label="Takes" title={title}>
      {said(caption) && <p>{said(caption)}</p>}
      <ul className="genui-takes">
        {takes.map((take) => <li key={take.id}><Tile take={take} isInFilm={take.id === inFilm} /></li>)}
      </ul>
      <Button look="quiet" onClick={() => go(projectHref(shot.projectId ?? "", { shot: shotId }, "production"))}>See them in Production</Button>
    </Frame>
  );
}

const WAITS: Partial<Record<Take["data"]["status"], string>> = { waiting: "On its way", failed: "Didn’t work", rejected: "Turned down" };

function Tile({ take, isInFilm }: { take: Take; isInFilm: boolean }) {
  const store = useStore();
  const { number, status, assetId } = take.data;
  const asset = useEntity("asset", assetId);
  const picture = asset && posterOf(asset.data);
  const state = isInFilm ? "In the film" : (WAITS[status] ?? (asset ? undefined : "Not here yet"));
  const pick = () => {
    const shot = store.get("shot", take.data.shotId);
    if (shot) pickTake(store, shot, take);
  };
  return (
    <BareButton type="button" aria-label={`Use take ${number}`} aria-pressed={isInFilm} disabled={!asset || WAITS[status] !== undefined} onClick={pick}>
      <span className="genui-picture">{picture && <img src={picture} alt="" draggable={false} />}</span>
      <span>Take {number}</span>
      {state && <span className="genui-quiet">{isInFilm && <Check aria-hidden="true" />}{state}</span>}
    </BareButton>
  );
}

function CostQuote({ quoteId, summary }: CardProps<"CostQuote">) {
  const quoted = useSelect((store) => quotedIn(store, quoteId), same);
  const ask = useReview();
  if (!quoted) return <Frame label="Price"><Gone>Quote unavailable. Ask for the price again.</Gone></Frame>;
  const { projectId, provider, centicredits, isCap, why, shots, lines, isStills, isAway } = quoted;
  return (
    <Frame label="Price" title={isStills ? (shots === 1 ? "1 drawing" : `${shots} drawings`) : countOf(shots, lines)}>
      {saidByPrice(summary) && <p>{saidByPrice(summary)}</p>}
      {centicredits !== undefined && (
        <p className="genui-price">
          <strong className="data">{isCap && "At most "}{credits(centicredits)}</strong> <span>to {providerName(provider)}</span>
        </p>
      )}
      {(why || centicredits === undefined) && <Gone>{why ?? "Asking for the price"}</Gone>}
      {!why && centicredits !== undefined && (isAway
        ? <Button onClick={() => go(projectHref(projectId))}>Open the film first</Button>
        : ask && (
          <>
            <Button onClick={() => ask(quoteId)}>Review and approve</Button>
            <Gone>Nothing is bought until you say yes to the price there.</Gone>
          </>
        ))}
    </Frame>
  );
}

/** Comparing takes the square of the length. A text this long is read as a whole anyway. */
const LONG = 6_000;

function PitchDiff({ sceneId, title, before, after, summary }: CardProps<"PitchDiff">) {
  const scene = useEntity("scene", sceneId);
  const parts = useMemo(
    () => (before.length + after.length > LONG ? [{ text: before, is: "gone" as const }, { text: after, is: "new" as const }] : difference(before, after)),
    [before, after],
  );
  const side = (its: "gone" | "new") => parts.filter(({ is }) => is === "same" || is === its).map(({ text, is }, index) => {
    if (is === "same") return <span key={index}>{text}</span>;
    return is === "gone" ? <del key={index}>{text}</del> : <ins key={index}>{text}</ins>;
  });
  return (
    <Frame label="Suggested words" title={title || scene?.data.title}>
      {summary && <p>{summary}</p>}
      <dl className="genui-diff">
        <div><dt>Now</dt><dd>{before.trim() ? side("gone") : "Nothing yet"}</dd></div>
        <div><dt>Suggested</dt><dd>{after.trim() ? side("new") : "Nothing. It goes."}</dd></div>
      </dl>
      {scene?.projectId && <Button look="quiet" onClick={() => go(projectHref(scene.projectId ?? "", { scene: scene.id }))}>Go to the scene</Button>}
    </Frame>
  );
}

const ROLES = { main: "A main part", minor: "A small part" };

function CharacterCard({ castId, note }: CardProps<"CharacterCard">) {
  const person = useEntity("character", castId);
  const picture = useSelect((store) => person?.data.referenceAssetIds.flatMap((id) => {
    const asset = store.get("asset", id);
    return (asset && posterOf(asset.data)) ?? [];
  })[0]);
  if (!person) return <Frame label="Cast"><Gone>They aren’t in the cast any more.</Gone></Frame>;
  const { name, description, role, voice } = person.data;
  const sound = findVoice(voice);
  return (
    <Frame label="Cast" title={name || "Unnamed"}>
      <div className="genui-person">
        <span className="genui-picture">{picture ? <img src={picture} alt="" draggable={false} /> : <b aria-hidden="true">{(name || "?").slice(0, 1)}</b>}</span>
        <div>
          {role && <p className="genui-quiet">{ROLES[role]}</p>}
          {description && <p className="genui-about">{description}</p>}
          <p className="genui-quiet">{sound ? `Voice: ${sound.name}. ${sound.sounds}.` : voice ? "Has a voice" : "No voice yet"}</p>
        </div>
      </div>
      {said(note) && <p>{said(note)}</p>}
      <Button look="quiet" onClick={() => go(pageHref("cast", castId))}>Open their page</Button>
    </Frame>
  );
}

/** The ones ALM can work with. A name that isn't here is somebody else's, and gets no button. */
const PROVIDERS: Readonly<Record<string, string>> = {
  codex: "Codex", claude: "Claude", google: "Gemini", openai: "OpenAI API", anthropic: "Anthropic API", "gemini-api": "Gemini API", openrouter: "OpenRouter",
  xai: "Grok", ollama: "Ollama", lmstudio: "LM Studio", higgsfield: "Higgsfield", fal: "fal.ai", elevenlabs: "ElevenLabs",
};

function ConnectProvider({ providerId, reason }: CardProps<"ConnectProvider">) {
  const name = Object.hasOwn(PROVIDERS, providerId) ? PROVIDERS[providerId] : undefined;
  if (!name) return <Frame label="Provider"><Gone>ALM doesn’t know that provider.</Gone></Frame>;
  return (
    <Frame label="Provider" title={`Connect ${name}`}>
      {said(reason) && <p>{said(reason)}</p>}
      <Gone>Keys and passwords never go in this chat.</Gone>
      <Button onClick={() => go(pageHref("settings"))}>Open Settings</Button>
    </Frame>
  );
}

export const Broken = () => <p className="genui-quiet">There was a card here that ALM can’t show.</p>;

/** A card that breaks says so in its own place. json-render would leave nothing there. React only offers this as a class. */
class Hold extends Component<{ children: ReactNode }, { isBroken: boolean }> {
  override state = { isBroken: false };
  static getDerivedStateFromError = () => ({ isBroken: true });
  override render(): ReactNode {
    return this.state.isBroken ? <Broken /> : this.props.children;
  }
}

export const { registry } = defineRegistry(catalog, {
  components: {
    TakeComparison: ({ props }) => <Hold><TakeComparison {...props} /></Hold>,
    CostQuote: ({ props }) => <Hold><CostQuote {...props} /></Hold>,
    PitchDiff: ({ props }) => <Hold><PitchDiff {...props} /></Hold>,
    CharacterCard: ({ props }) => <Hold><CharacterCard {...props} /></Hold>,
    ConnectProvider: ({ props }) => <Hold><ConnectProvider {...props} /></Hold>,
  },
});
