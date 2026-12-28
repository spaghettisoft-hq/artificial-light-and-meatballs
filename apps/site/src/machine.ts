import { usd } from "./money.ts";
import { find, isCalm, whenSeen } from "./page.ts";
import { armLever } from "./projectionist.ts";
import { makeReels, REELS, type Stops } from "./reels.ts";

/** It is rigged, as they all are. The sixth one is right in every window, and still no film. After these it is luck. */
const FIRST: readonly Stops[] = [[1, 0, 0], [0, 0, 2], [0, 1, 0], [2, 0, 0], [0, 2, 1], [0, 0, 0], [1, 0, 2], [2, 1, 0]];
/** Long enough to read the headline first. */
const SHOWS_AFTER_MS = 1600;
const any = (): number => (Math.random() < 0.42 ? 0 : 1 + Math.floor(Math.random() * 2));

export async function startMachine(): Promise<void> {
  const machine = find<HTMLElement>("#machine");
  const says = find<HTMLElement>("#says");
  const button = find<HTMLButtonElement>("#pull");
  const spin = await makeReels(find<HTMLCanvasElement>("#reels"));
  let pulls = 0;
  let isBusy = false;
  let hasShown = false;
  let isVisible = false;
  let showTimer: ReturnType<typeof setTimeout> | undefined;

  /** `isShown` is the one he does himself, so everybody sees what the lever is for. The pointer stays until somebody has pulled it. */
  async function pull(isShown = false): Promise<void> {
    if (isBusy) return;
    clearTimeout(showTimer);
    showTimer = undefined;
    if (!isShown) machine.dataset.pulled = "";
    // Nobody asked for that one, so it isn't read out.
    says.ariaLive = isShown ? "off" : "polite";
    isBusy = true;
    pulls += 1;
    machine.dataset.spinning = "";
    // Not `disabled`, which would take the focus from whoever pressed it with a key.
    button.setAttribute("aria-disabled", "true");
    says.textContent = "Generating…";
    find("#tally").textContent = `${pulls} ${pulls === 1 ? "clip" : "clips"}, no film`;
    find("#spent").textContent = usd(pulls * __CLIP_CENTS__);
    const stops = FIRST[pulls - 1] ?? ([any(), any(), any()] as const);
    await spin(stops);
    const wrong = REELS.flatMap((reel, index) => reel[stops[index] ?? 0]?.wrong ?? []);
    says.textContent = wrong.length > 0 ? wrong.join(" ") : "All correct, and two seconds too long for the joke.";
    delete machine.dataset.spinning;
    button.removeAttribute("aria-disabled");
    find("#pull-word").textContent = pulls > 4 ? "One more try" : "Pull it again";
    isBusy = false;
  }

  const { kick } = armLever(() => void pull());
  button.addEventListener("click", () => {
    if (!isBusy) kick();
    void pull();
  });

  whenSeen(machine, (isSeen) => {
    isVisible = isSeen;
    if (!isSeen) {
      clearTimeout(showTimer);
      showTimer = undefined;
      return;
    }
    if (hasShown || pulls > 0 || isCalm() || showTimer !== undefined) return;
    showTimer = setTimeout(() => {
      showTimer = undefined;
      if (pulls > 0 || hasShown || !isVisible || isCalm()) return;
      hasShown = true;
      kick();
      void pull(true);
    }, SHOWS_AFTER_MS);
  });
}
