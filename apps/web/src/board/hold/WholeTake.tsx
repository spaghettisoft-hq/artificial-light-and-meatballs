import { useEffect, useLayoutEffect, useRef } from "react";
import { vendorName } from "../../protocol/providers";
import { IconButton } from "../../ui";
import { X } from "../../ui/icons";
import type { Seat } from "./model";

/** How close to the end still counts as reading along. */
const NEAR = 60;

/** Everything a writer has so far. It scrolls along while he is at the end, and stays put once he goes back. */
export function WholeTake({ seat: { vendor, state, title, lines }, onClose }: { seat: Seat; onClose: () => void }) {
  const element = useRef<HTMLDialogElement>(null);
  const isAtEnd = useRef(true);
  const name = vendorName(vendor);
  useEffect(() => {
    const dialog = element.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  useLayoutEffect(() => {
    const dialog = element.current;
    if (dialog && isAtEnd.current && state === "writing") dialog.scrollTop = dialog.scrollHeight;
  }, [lines, state]);
  return (
    <dialog
      ref={element}
      className="whole-take"
      aria-label={`What ${name} wrote`}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
        isAtEnd.current = scrollHeight - scrollTop - clientHeight < NEAR;
      }}
    >
      <article>
        <header>
          <span>{name}</span>
          <IconButton label="Close" keys="escape" icon={<X />} onClick={onClose} />
        </header>
        {title && <h2>{title}</h2>}
        <ol>
          {lines.map(({ id, speaker, text, action }) => (
            <li key={id}>
              <b>{text ? speaker : ""}</b>
              <span>
                {text}
                {action && <em>{action}</em>}
              </span>
            </li>
          ))}
        </ol>
        {state === "writing" && <span className="caret" aria-hidden="true" />}
      </article>
    </dialog>
  );
}
