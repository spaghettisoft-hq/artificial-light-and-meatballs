import type { AgentComponent } from "@ui-sdk/core/agent";
import type { UiControl } from "../protocol/splicey";
import { captureUiSnapshot } from "./agent";
import { brief } from "./map/facts";

/** What the server takes is 64 KB for a whole answer. */
const MOST_BYTES = 40_000;
const MOST_ITEMS = 40;
const ACTIONS = ["press", "setValue", "setOpen"] as const;

/** The controls that can be used now, short enough to send. */
export function controlsNow(): { controls: UiControl[]; hasMore: boolean } {
  const { controls: all, hasMore } = captureUiSnapshot();
  const encoder = new TextEncoder();
  const controls: UiControl[] = [];
  let bytes = 0;
  for (const one of all) {
    const control = controlOf(one);
    bytes += encoder.encode(JSON.stringify(control)).length + 1;
    if (bytes > MOST_BYTES) break;
    controls.push(control);
  }
  return { controls, hasMore: controls.length < all.length || hasMore };
}

const number = (value: unknown): value is number => typeof value === "number";

/** Only what the protocol has a place for. The SDK adds more, such as where in the source something is. */
function controlOf(one: AgentComponent): UiControl {
  const { ref, component, label, row, section, value, min, max, step, items, text, buttons, disabled, confirm, actions } = one;
  const around = [section, row].filter(Boolean).join(", ");
  const said = text?.join(" ");
  return {
    ref,
    is: component,
    ...(label && { label: brief(label, 90) }),
    ...(around && { around: brief(around, 90) }),
    ...(typeof value === "string" && { value: brief(value) }),
    ...((number(value) || typeof value === "boolean") && { value }),
    ...(number(min) && { min }),
    ...(number(max) && { max }),
    ...(number(step) && { step }),
    ...(items && items.length > 0 && { items: items.slice(0, MOST_ITEMS).map((item) => ({ value: item.value, label: brief(item.label, 90) })) }),
    ...(said && { text: brief(said) }),
    ...(buttons && buttons.length > 0 && { buttons: buttons.slice(0, MOST_ITEMS).map((each) => brief(each, 90)) }),
    ...(disabled === true && { isOff: true }),
    ...(confirm !== undefined && { onlyDirector: brief(confirm) }),
    actions: confirm === undefined ? ACTIONS.filter((action) => actions.includes(action)) : [],
  };
}
