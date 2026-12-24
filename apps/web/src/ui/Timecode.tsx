/** `m:ss:ff`, everywhere. */
export function formatTimecode(frame: number, fps: number): string {
  const whole = Math.max(0, Math.floor(frame));
  const rate = Math.max(1, Math.round(fps));
  const seconds = Math.floor(whole / rate);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}:${pad(whole % rate)}`;
}

type TimecodeProps = {
  frame: number;
  fps: number;
  /** A link to the frame. Leave it out only for a duration. */
  href?: string;
};

export function Timecode({ frame, fps, href }: TimecodeProps) {
  const text = formatTimecode(frame, fps);
  if (!href) return <span className="data timecode">{text}</span>;
  return (
    <a className="data timecode" href={href} aria-label={`Go to ${text}`}>
      {text}
    </a>
  );
}
