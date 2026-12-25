import { useCallback, useEffect, useRef, useState } from "react";
import type { EntityOf } from "../protocol";
import { useStore } from "../store";
import { MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { LIKENESS, LIKENESSES, type Likeness as Status } from "./likeness-words";
import { does } from "../ui/is";

/** Whether this face may be shown, in words, and the one place the director says yes. */
export function Likeness({ character: { id, data } }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const { label, means, tone } = LIKENESS[data.likeness];
  const set = (likeness: Status) => {
    const words = likeness === "parodySigned" ? `Sign off ${data.name}` : `Mark ${data.name} “${LIKENESS[likeness].label.toLowerCase()}”`;
    store.change(words, (tx) => tx.patch("character", id, { likeness }));
  };
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <section className="likeness" aria-label="Likeness">
      <BareButton ref={anchor} type="button" aria-haspopup="menu" aria-expanded={open} data-tip="Change the likeness status" onClick={() => setOpen((was) => !was)}>
        <span className="status-word" data-tone={tone}>
          <span className="status-mark" aria-hidden="true" />
          {label}
        </span>
      </BareButton>
      {means && <p>{means}</p>}
      {data.likeness === "parodyPending" && <SignOff name={data.name} onSign={() => set("parodySigned")} />}
      <MenuList
        open={open}
        onClose={useCallback(() => setOpen(false), [])}
        anchor={anchor}
        label="Likeness status"
        items={LIKENESSES.filter((each) => each !== "parodySigned" || data.likeness === each).map((each) => ({
          id: each,
          label: LIKENESS[each].label,
          checked: each === data.likeness,
          isTheirs: `Says about ${data.name || "this person"}: ${LIKENESS[each].label}`,
          onSelect: () => set(each),
        }))}
      />
    </section>
  );
}

const HOLD_MS = 900;

/** Press and hold, so it is never a slip. The line is drawn as a signature is. */
function SignOff({ name, onSign }: { name: string; onSign: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef(0);
  const sign = useRef(onSign);
  useEffect(() => {
    sign.current = onSign;
  });
  const start = () => {
    if (holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => sign.current(), HOLD_MS);
  };
  const stop = () => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <BareButton
      type="button"
      className="sign-off"
      {...does("Signs off that this parody of a real person may be shown", { isFinal: true })}
      data-holding={holding ? "" : undefined}
      aria-label={`Sign off ${name}. Press and hold`}
      onPointerDown={(event) => event.button === 0 && start()}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        start();
      }}
      onKeyUp={stop}
      onBlur={stop}
      // A screen reader presses without a pointer or a key, and has just read what this does.
      onClick={(event) => event.detail === 0 && !holding && event.nativeEvent.isTrusted && onSign()}
    >
      <span>{holding ? "Keep holding" : "Hold to sign off"}</span>
      <svg viewBox="0 0 120 22" aria-hidden="true">
        <path pathLength="1" d="M4 15c8-14 14-14 12-2s4 2 8-3 6 0 5 4 6 0 9-4 5-2 4 3 7-1 10-5 5 0 4 4c10 2 20-7 30-5s18 5 30-1" />
      </svg>
    </BareButton>
  );
}
