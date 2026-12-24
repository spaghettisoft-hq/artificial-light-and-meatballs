import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { useRef } from "react";
import { slider, writeInto } from "./primitives";

type SliderProps = {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** Reads the value aloud and in the tooltip, such as "-6 dB". */
  format?: (value: number) => string;
  onChange: (value: number) => void;
};

export function Slider({ label, value, min = 0, max = 100, step = 1, format = String, onChange }: SliderProps) {
  const fraction = max > min ? (value - min) / (max - min) : 0;
  const range = useRef<HTMLInputElement>(null);
  const handle = usePrimitive(slider, { value, min, max, step, onValueChange: (next) => writeInto(range.current, String(next)) });
  return usePart(
    handle,
    "input",
    {},
    {
      ref: range,
      type: "range",
      className: "slider",
      "aria-label": label,
      "aria-valuetext": format(value),
      min,
      max,
      step,
      value,
      style: { "--fill": `${fraction * 100}%` },
      onChange: (event) => onChange(event.target.valueAsNumber),
    },
    "input",
  );
}
