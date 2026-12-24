import { createChange, definePrimitive } from "@ui-sdk/core";
import { pressAs, pressingNow } from "./pressing";

/*
 * How the UI SDK sees the controls here that are the browser's own: a <dialog>, a popover, a range, radio buttons
 * and text fields. The SDK's ready-made parts draw other elements, and then the shortcuts, the styles and Splicey's
 * hands, which all look for the native ones, would miss them. So these only give each control its name, its state
 * and what an agent may do with it.
 */

/** A change made from code may cost nothing, unless it is part of a press that has a limit. Only while the change itself runs. */
const fromCode = <T>(change: () => T): T => pressAs(pressingNow() ?? { limit: 0, words: "" }, change);

type SurfaceOptions = { open: boolean; onOpenChange: (open: boolean) => void };

const surface = (name: string) =>
  definePrimitive({
    name,
    options: { open: "boolean", onOpenChange: "callback" },
    state: ({ open }: SurfaceOptions) => ({ open }),
    sync: ({ open }) => ({ open }),
    api: (context) => {
      const change = createChange(context);
      return { setOpen: (open: boolean) => fromCode(() => change("open", open, { reason: "imperative" })) };
    },
    slots: (slot) => ({ content: slot({}) }),
    agent: { actions: ["setOpen"], shown: ({ open }) => open },
  });

export const dialog = surface("dialog");
export const popover = surface("popover");
export const menu = surface("menu");

type TextOptions = { value: string; readOnly?: boolean; onValueChange: (value: string) => void };

const text = (name: "input" | "textarea") =>
  definePrimitive({
    name,
    options: { value: "string", readOnly: "boolean", onValueChange: "callback" },
    state: ({ value, readOnly = false }: TextOptions) => ({ value, readOnly }),
    sync: ({ value, readOnly = false }) => ({ value, readOnly }),
    api: (context) => {
      const change = createChange(context);
      return { setValue: (value: string) => fromCode(() => change("value", value, { reason: "imperative" })) };
    },
    slots: (slot) => ({ input: slot({}) }),
    agent: { actions: ["setValue"] },
  });

export const input = text("input");
export const textarea = text("textarea");

type SliderOptions = { value: number; min: number; max: number; step: number; onValueChange: (value: number) => void };

export const slider = definePrimitive({
  name: "slider",
  options: { value: "number", min: "number", max: "number", step: "number", onValueChange: "callback" },
  state: ({ value, min, max, step }: SliderOptions) => ({ value, min, max, step }),
  sync: ({ value, min, max, step }) => ({ value, min, max, step }),
  api: (context) => {
    const change = createChange(context);
    return { setValue: (value: number) => fromCode(() => change("value", value, { reason: "imperative" })) };
  },
  slots: (slot) => ({ input: slot({}) }),
  agent: { actions: ["setValue"] },
});

type ChoiceOptions = { value: string; items: readonly { value: string; label: string }[]; onValueChange: (value: string) => void };

export const segmentedControl = definePrimitive({
  name: "segmented-control",
  options: { value: "string", items: "value", onValueChange: "callback" },
  state: ({ value }: ChoiceOptions) => ({ value }),
  sync: ({ value }) => ({ value }),
  api: (context) => {
    const change = createChange(context);
    return {
      setValue: (value: string) => fromCode(() => change("value", value, { reason: "imperative" })),
      items: () => context.options().items,
    };
  },
  slots: (slot) => ({ root: slot({}) }),
  agent: { actions: ["setValue"], closed: true, items: (api) => api.items() },
});

/** Puts a value in a field the way a finger does, so it is held to the same limits and goes through the same handlers. */
export function writeInto(field: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!field) return;
  // React puts a setter of its own on the element, and hears no change that went through that one.
  const { prototype } = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
