import type { ReactNode } from "react";
import type { Scope } from "../film";
import { type FilmPlayer, usePlayerState } from "../player";
import { runCommand } from "../shell/commands";
import { InlineText, KeyHint, SegmentedControl, Timecode } from "../ui";
import type { Composer as ComposerModel } from "./use-composer";

type ComposerProps = { composer: ComposerModel; player: FilmPlayer };

const SCOPES: { value: Scope; label: string }[] = [
  { value: "frame", label: "Frame" },
  { value: "line", label: "Line" },
  { value: "scene", label: "Scene" },
];

/** Where a note is written. It is always on the page, so the caret is one key away. */
export function Composer({ composer, player }: ComposerProps) {
  const { draft, write, open, finish, leave, attach } = composer;
  const { film } = usePlayerState(player);
  const hasLines = (film?.beats.length ?? 0) > 0;
  return (
    <div
      className="composer"
      data-open={draft ? "" : undefined}
      // Until it is a note, Cmd+Z belongs to these words.
      data-own-undo=""
      onFocus={() => !draft && open()}
      onBlur={(event) => {
        // Another window took the caret. It comes back here.
        if (!document.hasFocus() || event.currentTarget.contains(event.relatedTarget)) return;
        leave();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        leave();
      }}
    >
      <div className="composer-field">
        <InlineText
          ref={attach}
          label="Write a note"
          placeholder={draft ? "What’s wrong here?" : "Say what’s wrong"}
          value={draft?.text ?? ""}
          onChange={write}
          onSubmit={finish}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            runCommand("send-notes");
          }}
        />
        {!draft && <KeyHint keys="n" />}
      </div>
      {draft && (
        // A press here must not take the caret away. Safari on a phone still moves it when only the pointer event is stopped.
        <div className="composer-about" onMouseDown={(event) => event.preventDefault()}>
          {draft.whole ? (
            <About>The whole film</About>
          ) : (
            <Timecode frame={draft.range?.at ?? draft.frame} fps={film?.fps ?? 24} />
          )}
          {draft.range && <About>The part you marked</About>}
          {draft.region && <About>Where you pointed</About>}
          {!draft.whole && !draft.range && !draft.region && (
            <SegmentedControl
              label="What the note is about"
              value={draft.scope}
              options={hasLines ? SCOPES : SCOPES.filter(({ value }) => value !== "line")}
              onChange={composer.aim}
            />
          )}
        </div>
      )}
    </div>
  );
}

const About = ({ children }: { children: ReactNode }) => <span className="composer-what">{children}</span>;

/** The same thing on the picture, for full screen. The time is already in the bar below. */
export function ComposerDock(props: ComposerProps) {
  return (
    <div className="composer-dock">
      <Composer {...props} />
    </div>
  );
}
