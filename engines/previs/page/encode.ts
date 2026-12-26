// Writes H.264 in the page itself, on the graphics card where there is one. A browser that can't says so before anything
// is drawn, and then FFmpeg gets every picture instead.
import type { PrevisPass } from "../../../apps/web/src/protocol/index.ts";
import type { Piece } from "./api.ts";

/** High profile, from what every player takes to what a large picture needs. */
const LEVELS = ["avc1.640028", "avc1.64002a", "avc1.640033", "avc1.640034"];
const KEY_SECONDS = 2;
/** So many pictures at once are enough to keep it busy, and more only take memory. */
const MOST_WAITING = 6;
/** Looks away for a moment while it catches up. By the page's own clock, before any code that came along could replace it. */
const later = window.setTimeout.bind(window);
const aMoment = (): Promise<void> => new Promise((resolve) => void later(resolve, 1));

type Size = { width: number; height: number; fps: number };

async function configFor({ width, height, fps }: Size): Promise<VideoEncoderConfig | undefined> {
  if (typeof VideoEncoder === "undefined") return undefined;
  const bitrate = Math.min(80e6, Math.max(2e6, Math.round(width * height * Math.min(fps, 60) * 0.4)));
  for (const hardwareAcceleration of ["prefer-hardware", "no-preference"] as const) {
    for (const codec of LEVELS) {
      const config: VideoEncoderConfig = { codec, width, height, framerate: fps, bitrate, hardwareAcceleration, latencyMode: "quality", avc: { format: "annexb" } };
      const { supported } = await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
      if (supported) return config;
    }
  }
  return undefined;
}

export class Encoders {
  private readonly each = new Map<PrevisPass, VideoEncoder>();
  private ready: Piece[] = [];
  private trouble: Error | undefined;
  private readonly fps: number;

  private constructor(fps: number) {
    this.fps = fps;
  }

  static async open(passes: readonly PrevisPass[], size: Size): Promise<Encoders | undefined> {
    const config = await configFor(size);
    if (!config) return undefined;
    const made = new Encoders(size.fps);
    for (const pass of passes) {
      const encoder = new VideoEncoder({
        output: (chunk) => {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          made.ready.push({ type: "h264", pass, data: base64(bytes) });
        },
        error: (error) => (made.trouble ??= error),
      });
      encoder.configure(config);
      made.each.set(pass, encoder);
    }
    return made;
  }

  async add(pass: PrevisPass, canvas: HTMLCanvasElement, frame: number): Promise<void> {
    const encoder = this.each.get(pass);
    if (!encoder) throw new Error("That pass has no encoder.");
    const picture = new VideoFrame(canvas, { timestamp: Math.round((frame * 1e6) / this.fps), duration: Math.round(1e6 / this.fps), alpha: "discard" });
    try {
      this.check();
      encoder.encode(picture, { keyFrame: frame % Math.max(1, Math.round(this.fps * KEY_SECONDS)) === 0 });
    } finally {
      picture.close();
    }
    while (encoder.encodeQueueSize > MOST_WAITING) {
      this.check();
      await aMoment();
    }
  }

  take(): Piece[] {
    this.check();
    const { ready } = this;
    this.ready = [];
    return ready;
  }

  async finish(): Promise<Piece[]> {
    for (const encoder of this.each.values()) {
      await encoder.flush();
      encoder.close();
    }
    return this.take();
  }

  private check(): void {
    if (this.trouble) throw this.trouble;
  }
}

/** In parts, because a call takes only so many arguments. */
export function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}
