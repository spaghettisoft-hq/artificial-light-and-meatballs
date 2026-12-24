import { type Dispatch, type RefObject, type SetStateAction, useEffect, useState } from "react";
import { observeSize } from "./observe-size";

const LIGHTS_DOWN_MS = 1600;

/**
 * Screening mode. Everything but the picture dims like house lights, and comes up a
 * little when the mouse moves. The dimmer sits over the whole page with a hole cut for
 * the picture, so it works wherever the stage is placed.
 */
export function useScreening(
  picture: RefObject<HTMLElement | null>,
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [on, setOn] = useState(false);

  useEffect(() => {
    const element = picture.current;
    if (!on || !element) return undefined;
    const dimmer = document.createElement("div");
    dimmer.className = "alm-house-lights";
    document.body.append(dimmer);
    const { dataset } = document.documentElement;
    dataset.screening = "up";

    const cut = (): void => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const { innerWidth: w, innerHeight: h } = window;
      dimmer.style.clipPath =
        `path(evenodd, "M0 0H${w}V${h}H0Z M${left} ${top}H${right}V${bottom}H${left}Z")`;
      // The front row sits before the picture, wherever that is.
      const { style } = document.documentElement;
      style.setProperty("--house-at", `${(left + right) / 2}px`);
      style.setProperty("--house-width", `${right - left}px`);
    };
    cut();
    const unwatch = observeSize(element, cut);
    window.addEventListener("resize", cut);
    window.addEventListener("scroll", cut, true);
    document.addEventListener("fullscreenchange", cut);

    // One frame later, so there is something to fade from.
    const start = requestAnimationFrame(() => {
      dimmer.dataset.down = "";
      dataset.screening = "down";
    });
    let timer = 0;
    const raise = (): void => {
      delete dimmer.dataset.down;
      dataset.screening = "up";
      cut();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        dimmer.dataset.down = "";
        dataset.screening = "down";
      }, LIGHTS_DOWN_MS);
    };
    const leave = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOn(false);
    };
    document.addEventListener("pointermove", raise);
    document.addEventListener("keydown", leave);
    return () => {
      cancelAnimationFrame(start);
      window.clearTimeout(timer);
      unwatch();
      window.removeEventListener("resize", cut);
      window.removeEventListener("scroll", cut, true);
      document.removeEventListener("fullscreenchange", cut);
      document.removeEventListener("pointermove", raise);
      document.removeEventListener("keydown", leave);
      delete dataset.screening;
      delete dimmer.dataset.down;
      dimmer.dataset.leaving = "";
      window.setTimeout(() => dimmer.remove(), 450);
    };
  }, [on, picture]);

  return [on, setOn];
}
