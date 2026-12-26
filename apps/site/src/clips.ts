import { calm, clamp, everyFrame, find, findAll, isNear, narrow, whenSeen } from "./page.ts";

/** Whether the clips move by themselves. One button under each window changes it for all of them. */
let isMoving = !calm.matches;
/** The clips that can be seen, and may play. */
const wanted = new Set<HTMLVideoElement>();

const play = (clip: HTMLVideoElement): void => void clip.play().catch(() => undefined); // The browser may say no, and then its still stays.

function want(clip: HTMLVideoElement, isWanted: boolean): void {
  if (isWanted) wanted.add(clip);
  else wanted.delete(clip);
  if (isWanted && isMoving) play(clip);
  else clip.pause();
}

function move(isOn: boolean): void {
  isMoving = isOn;
  for (const button of findAll<HTMLButtonElement>(".pause")) label(button);
  for (const clip of wanted) want(clip, true);
}

/** Its still stays then, and the style sheet takes the button away. */
function noteMissing(clip: HTMLVideoElement): void {
  const note = (): void => void clip.setAttribute("data-missing", "");
  if (clip.error) note();
  else clip.addEventListener("error", note);
}

function label(button: HTMLButtonElement): void {
  button.textContent = isMoving ? "Pause" : "Play";
  button.toggleAttribute("data-still", !isMoving);
}

/** Nothing here has a sound, so there is one thing to press. */
function addButton(window: Element): void {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "pause" });
  label(button);
  button.addEventListener("click", () => move(!isMoving));
  window.after(button);
}

/** Whoever asks for less motion while the page is open gets it at once. */
calm.addEventListener("change", () => move(!calm.matches));

/** The writers' room, and what happens in it. A press on a caption goes there. */
export function startTable(): void {
  const clip = find<HTMLVideoElement>("#table");
  const captions = findAll<HTMLButtonElement>("#chapters button");
  const starts = captions.map(({ dataset }) => Number(dataset.at));
  noteMissing(clip);
  addButton(find("#table-window"));
  whenSeen(clip, (isSeen) => want(clip, isSeen));
  for (const [index, caption] of captions.entries()) {
    caption.addEventListener("click", () => {
      clip.currentTime = (starts[index] ?? 0) + 0.05;
    });
  }
  everyFrame(() => {
    if (!isNear(clip)) return;
    const end = Number.isFinite(clip.duration) ? clip.duration : (starts.at(-1) ?? 0) + 10;
    for (const [index, caption] of captions.entries()) {
      const start = starts[index] ?? 0;
      // Without its clip nothing goes on in there.
      const part = clip.readyState === HTMLMediaElement.HAVE_NOTHING ? 0 : clamp((clip.currentTime - start) / ((starts[index + 1] ?? end) - start));
      caption.style.setProperty("--part", part.toFixed(3));
      if (part > 0 && part < 1) caption.setAttribute("aria-current", "step");
      else caption.removeAttribute("aria-current");
    }
  });
}

/**
 * What comes after it. With room for two columns there is one window, and it shows the step that is being read. In one
 * column each step has a window of its own.
 */
export function startSteps(): void {
  const section = find("#steps");
  const shared = find("#step-window");
  const steps = findAll<HTMLElement>(".step");
  const clips = findAll<HTMLVideoElement | HTMLImageElement>("[data-step]");
  const seen = new Set<Element>();
  let shown = -1;
  /** The clips have just come to another place, as when somebody turns a tablet. They go on from where they were. */
  let isMoved = false;

  function update(): void {
    for (const [at, clip] of clips.entries()) if (clip instanceof HTMLVideoElement) want(clip, seen.has(clip) && (narrow.matches || at === shown));
  }

  function show(index: number): void {
    if (index === shown) return;
    shown = index;
    for (const [at, step] of steps.entries()) step.toggleAttribute("data-on", at === index);
    for (const [at, clip] of clips.entries()) {
      clip.toggleAttribute("data-on", at === index);
      if (clip instanceof HTMLVideoElement && at === index && !isMoved) clip.currentTime = 0;
    }
    isMoved = false;
    update();
  }

  function place(): void {
    shown = -1;
    isMoved = true;
    for (const [index, clip] of clips.entries()) {
      const slot = steps[index]?.querySelector(".slot");
      if (narrow.matches) {
        const own = Object.assign(document.createElement("div"), { className: "window" });
        own.append(clip);
        slot?.replaceChildren(own);
        if (clip instanceof HTMLVideoElement) addButton(own);
      } else {
        shared.append(clip);
        slot?.replaceChildren();
      }
    }
    update();
  }
  addButton(shared);
  place();
  narrow.addEventListener("change", place);
  for (const clip of clips) {
    if (clip instanceof HTMLVideoElement) noteMissing(clip);
    whenSeen(clip, (isSeen) => {
      if (isSeen) seen.add(clip);
      else seen.delete(clip);
      update();
    });
  }

  everyFrame(() => {
    if (narrow.matches || !isNear(section)) return;
    const middle = innerHeight / 2;
    show(Math.max(0, steps.findLastIndex((step) => step.getBoundingClientRect().top < middle)));
  });
}
