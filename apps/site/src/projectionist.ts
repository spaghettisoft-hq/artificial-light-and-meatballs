import "../../web/src/art/art.css";
import "../../web/src/art/projectionist.css";
import meat from "../../web/src/art/projectionist-meat.webp";
import { projectionistRig, VIEW_BOX } from "../../web/src/art/projectionist-rig.ts";
import { clamp, everyFrame, find } from "./page.ts";

/** Where the arm turns, and how far down it goes, in the drawing's own units and in degrees. */
const HINGE = [-172, 62] as const;
const DOWN = 62;
/** Let go past this, and it counts as a pull. */
const PULLED = 36;

/** The app's own drawing, with the arm of a slot machine. The knob has the red of his eye. */
const ARM = `<defs>
  <linearGradient id="arm-steel" gradientUnits="userSpaceOnUse" x1="-216" y1="-38" x2="-192" y2="-46"><stop stop-color="#1b2029"/><stop offset=".25" stop-color="#f6faff"/><stop offset=".55" stop-color="#8d98a4"/><stop offset="1" stop-color="#20262f"/></linearGradient>
  <radialGradient id="arm-knob" cx=".34" cy=".3" r=".8"><stop stop-color="#ff8a74"/><stop offset=".35" stop-color="#e0282e"/><stop offset=".8" stop-color="#7c0b10"/><stop offset="1" stop-color="#35060a"/></radialGradient>
</defs>
<g class="arm">
  <g stroke-linecap="round"><path d="M-172 62L-236-150" stroke="#0b0e13" stroke-width="30"/><path d="M-172 62L-236-150" stroke="url(#arm-steel)" stroke-width="21"/><path d="M-179 58L-241-146" stroke="#f6faff" stroke-opacity=".75" stroke-width="3.5"/></g>
  <circle cx="-243" cy="-174" r="41" fill="url(#arm-knob)"/><ellipse cx="-257" cy="-190" rx="12" ry="8" fill="#fff" opacity=".85" transform="rotate(-38 -257 -190)"/>
</g>
<circle cx="-172" cy="62" r="31" fill="#8d98a4" stroke="#14181f" stroke-width="5"/>`;

export function drawProjectionist(): void {
  const svg = find<SVGSVGElement>("#projectionist");
  svg.setAttribute("viewBox", VIEW_BOX);
  svg.classList.add("alm-art", "projectionist");
  svg.dataset.state = "projecting";
  svg.innerHTML = ARM + projectionistRig(meat);
}

/** The middle of his glass on the screen, where all light on the page begins. */
export function lens(): { x: number; y: number } {
  const { left, top, width, height } = find("#projectionist").getBoundingClientRect();
  // From the drawing: the glass is at 206, 32 of a field that starts at -226, -452.
  return { x: left + (width * (206 + 226)) / 560, y: top + (height * (32 + 452)) / 790 };
}

/** The arm can be dragged, and springs back. `kick` moves it for whoever pressed the button instead. */
export function armLever(onPull: () => void): { kick: () => void } {
  const arm = find<SVGGElement>(".arm");
  const handle = find<HTMLElement>("#lever");
  let angle = 0;
  let speed = 0;
  let isHeld = false;
  const kick = (): void => void (speed = -12);

  handle.addEventListener("pointerdown", ({ pointerId, clientY }) => {
    isHeld = true;
    let farthest = 0;
    handle.setPointerCapture(pointerId);
    const move = (event: PointerEvent): void => {
      angle = -clamp((event.clientY - clientY) * 0.5, -4, DOWN);
      farthest = Math.min(farthest, angle);
    };
    const end = (event: PointerEvent): void => {
      isHeld = false;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (event.type === "pointercancel") return;
      const isTap = farthest > -3;
      if (isTap) kick();
      if (isTap || angle < -PULLED) onPull();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });

  everyFrame(() => {
    if (!isHeld) {
      if (angle === 0 && speed === 0) return;
      speed = (speed - angle * 0.09) * 0.86;
      angle += speed;
      if (Math.abs(angle) + Math.abs(speed) < 0.06) angle = speed = 0;
    }
    arm.setAttribute("transform", `rotate(${angle.toFixed(2)} ${HINGE.join(" ")})`);
  });
  return { kick };
}
