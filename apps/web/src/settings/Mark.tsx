import { DRAWN } from "./drawn";
import higgsfield from "./higgsfield.webp";

type Drawn = keyof typeof DRAWN;

/** Whose mark stands for whom, by the id in the registry or in the tools catalog. ChatGPT and the OpenAI API have the same maker. */
const MARKS: Readonly<Record<string, Drawn>> = {
  codex: "openai",
  openai: "openai",
  claude: "claude",
  anthropic: "anthropic",
  google: "gemini",
  "gemini-api": "gemini",
  openrouter: "openrouter",
  xai: "grok",
  ollama: "ollama",
  lmstudio: "lmstudio",
  fal: "fal",
  elevenlabs: "elevenlabs",
  ffmpeg: "ffmpeg",
  "parakeet-tdt-0.6b": "nvidia",
  "whisper-base": "openai",
  "whisper-large-v3-turbo": "openai",
};

/** Marks that nobody has drawn as a path yet. */
const PICTURES: Readonly<Record<string, string>> = { higgsfield };

/** The letters on the tile of whoever has no mark of their own. */
const LETTERS: Readonly<Record<string, string>> = { "kokoro-82m": "Ko", "piper-onnx": "Pi", "espeak-phonemizer": "eS", "os-voice": "OS" };

/** Their own color, near what they use themselves. Anybody else gets the same hue for the same name, wherever it stands. */
const HUES: Readonly<Record<string, number>> = { "kokoro-82m": 15, "piper-onnx": 235, "espeak-phonemizer": 280, "os-voice": 200 };
const hueOf = (id: string): number => HUES[id] ?? [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);

const lettersOf = (id: string, name: string): string => LETTERS[id] ?? (name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2) || "?");

type MarkProps = { id: string; name: string; /** In pixels, or as CSS says it, such as "0.8em" beside a word. */ size?: number | string; isDim?: boolean | undefined };

/** Who somebody is, at a glance. It says nothing to a screen reader, because their name always stands beside it. */
export function Mark({ id, name, size = 20, isDim }: MarkProps) {
  const drawn = MARKS[id];
  const style = { "--mark": typeof size === "number" ? `${size}px` : size };
  const picture = PICTURES[id];
  if (picture) return <img className="settings-mark" data-picture="" data-dim={isDim ? "" : undefined} style={style} src={picture} alt="" draggable={false} />;
  if (!drawn) {
    return (
      // The letters are drawn by the style sheet, so they are no part of the words around them.
      <span className="settings-mark" data-tile="" data-letters={lettersOf(id, name)} data-dim={isDim ? "" : undefined} style={{ ...style, "--hue": hueOf(id) }} aria-hidden="true" />
    );
  }
  return (
    <svg className="settings-mark" data-dim={isDim ? "" : undefined} style={style} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      {DRAWN[drawn].map((path, index) => (
        <path key={index} d={path.d} {...("opacity" in path && { opacity: path.opacity })} {...("isEvenOdd" in path && { fillRule: "evenodd" })} />
      ))}
    </svg>
  );
}
