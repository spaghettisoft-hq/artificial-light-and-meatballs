import { startSteps, startTable } from "./clips.ts";
import { startMachine } from "./machine.ts";
import { find } from "./page.ts";
import { startPlates } from "./plates.ts";
import { drawProjectionist, lens } from "./projectionist.ts";
import { startThread } from "./thread.ts";

/** His light is drawn by the style sheet, which has to know where his glass is. */
function aimLight(): void {
  const light = find<HTMLElement>(".light");
  const { left, top } = light.getBoundingClientRect();
  const { x, y } = lens();
  light.style.setProperty("--x", `${x - left}px`);
  light.style.setProperty("--y", `${y - top}px`);
}

function startCopying(): void {
  const button = find<HTMLButtonElement>("#copy");
  const command = find("#command");
  button.addEventListener("click", () => {
    void navigator.clipboard.writeText(command.textContent?.trim() ?? "").then(
      () => "Copied",
      () => {
        getSelection()?.selectAllChildren(command);
        return "Selected";
      },
    ).then((word) => {
      button.textContent = word;
      setTimeout(() => (button.textContent = "Copy"), 1600);
    });
  });
}

drawProjectionist();
new ResizeObserver(aimLight).observe(find("#machine"));
startTable();
startSteps();
startCopying();
startThread();
// These wait for pictures. The page is whole without them.
await Promise.all([startMachine(), startPlates()]);
document.documentElement.dataset.ready = "";
