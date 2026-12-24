import { useEffect, useRef } from "react";
import { Beam, Projector } from "./Projector";
import { Frame, useArtId, type ArtProps } from "./parts";

const FULL = 820, REDUCED = 180;
const CSS = `
.alm-launch{animation:alm-launch-out 180ms ease-in 640ms both}
.alm-launch .reels{animation:alm-launch-reels 820ms cubic-bezier(.5,0,.7,.6) both}
.alm-launch .sweep{animation:alm-launch-sweep 380ms cubic-bezier(.2,.8,.2,1) 240ms both}
.alm-launch .flood{animation:alm-launch-flood 310ms cubic-bezier(.5,0,.8,.4) 510ms both}
@keyframes alm-launch-reels{to{transform:rotate(620deg)}}
@keyframes alm-launch-sweep{from{opacity:0;transform:scale(.02,.5)}30%{opacity:1}to{opacity:1;transform:none}}
@keyframes alm-launch-flood{from{opacity:0;transform:scale(.5)}60%{opacity:.9}to{opacity:1;transform:scale(6)}}
@keyframes alm-launch-out{to{opacity:0}}
@media (prefers-reduced-motion:reduce){.alm-launch{animation:alm-in 120ms linear both!important}.alm-launch .flood{opacity:0}}`;

/**
 * Reels spin up, the beam sweeps on, the light fills the room and clears. Lay it over the app: what is
 * underneath appears inside the light. Done in 820 ms, or at once on any key or press. Calls onDone once.
 */
export function LaunchProjector({ size = 420, onDone, ...rest }: ArtProps & { onDone?: () => void }) {
  const id = useArtId(), done = useRef(onDone);
  useEffect(() => { done.current = onDone; }, [onDone]);
  useEffect(() => {
    let over = false;
    const finish = () => { if (!over) { over = true; stop(); done.current?.(); } };
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(finish, still ? REDUCED : FULL);
    const stop = () => { clearTimeout(timer); removeEventListener("keydown", finish); removeEventListener("pointerdown", finish); };
    addEventListener("keydown", finish);
    addEventListener("pointerdown", finish);
    return () => { over = true; stop(); };
  }, []);
  const light = (
    <>
      <g className="sweep"><Beam id={id} len={900} to={380} /></g>
      <circle className="flood" r="230" fill={`url(#${id}bloom)`} />
    </>
  );
  return (
    <Frame id={id} w={400} h={410} size={size} {...rest} className={`alm-launch ${rest.className ?? ""}`}>
      <style>{CSS}</style>
      <g transform="translate(122 240)"><Projector id={id} spin="reels" light={light} /></g>
    </Frame>
  );
}
