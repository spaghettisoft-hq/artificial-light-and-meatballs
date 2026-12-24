import "./premiere.css";
import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "../motion";
import { Projector } from "./Projector";
import { Frame, useArtId } from "./parts";

const LENGTH_MS = 5200;
const STILL_MS = 2600;

type PremiereProps = { title: string; onDone: () => void };

/**
 * The one big moment. The house goes dark, the projector lights up, and the film's name stands in
 * the beam. Any key or press ends it.
 */
export function Premiere({ title, onDone }: PremiereProps) {
  const id = useArtId();
  const root = useRef<HTMLDialogElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  useEffect(() => {
    // A dialog, so that it lies over everything and no key reaches the room behind it.
    root.current?.showModal();
    const end = (event?: Event) => {
      event?.preventDefault();
      done.current();
    };
    const timer = setTimeout(end, prefersReducedMotion() ? STILL_MS : LENGTH_MS);
    // The press that approved the cut is still going up.
    const armed = setTimeout(() => {
      addEventListener("keydown", end);
      addEventListener("pointerdown", end);
    }, 250);
    return () => {
      clearTimeout(timer);
      clearTimeout(armed);
      removeEventListener("keydown", end);
      removeEventListener("pointerdown", end);
    };
  }, []);
  const size = title.length > 40 ? "small" : title.length > 18 ? "medium" : "large";
  return (
    <dialog className="premiere" ref={root} aria-label={`Artificial Light and Meatballs presents ${title}`} onCancel={(event) => event.preventDefault()}>
      <div className="premiere-projector">
        <div className="premiere-beam" />
        <Frame id={id} w={400} h={410} size="100%">
          <g transform="translate(122 240)">
            <Projector id={id} spin="alm-spin-fast" />
          </g>
        </Frame>
      </div>
      <div className="premiere-words" data-size={size}>
        <p>Artificial Light <small>and</small> Meatballs presents</p>
        <strong>{title}</strong>
      </div>
      <span className="premiere-skip">Press anything to skip</span>
    </dialog>
  );
}
