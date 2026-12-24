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
  return (
    <input
      type="range"
      className="slider"
      aria-label={label}
      aria-valuetext={format(value)}
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ "--fill": `${fraction * 100}%` }}
      onChange={(event) => onChange(event.target.valueAsNumber)}
    />
  );
}
