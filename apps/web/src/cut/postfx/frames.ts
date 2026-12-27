import { useEffect, useRef, useState } from "react";
import { fullOf } from "../../media";
import type { DataOf } from "../../protocol";
import { LONGEST, type Picture } from "./one-frame";

type Asset = DataOf<"asset">;
const LONGEST_WAIT_MS = 8_000;

/** Single frames out of a clip or a picture, small, for looking at an effect. */
class Frames {
  private readonly source: HTMLVideoElement | HTMLImageElement;
  private readonly canvas = document.createElement("canvas");
  private readonly ready: Promise<void>;
  private readonly fps: number;
  /** One at a time, because a video is at one place at a time. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(asset: Asset, url: string, fps: number) {
    this.fps = fps;
    const isImage = asset.media === "image";
    const source = isImage ? new Image() : document.createElement("video");
    this.source = source;
    this.ready = heard(source, isImage ? "load" : "loadeddata");
    this.ready.catch(() => undefined);
    if (source instanceof HTMLVideoElement) Object.assign(source, { muted: true, playsInline: true, preload: "auto" });
    source.src = url;
  }

  /** The picture in a frame. `like` gives the shape that it fills, for a picture that lies over another one. */
  at(frame: number, like?: Pick<Picture, "width" | "height">): Promise<Picture> {
    const next = this.last.then(() => this.take(frame, like));
    this.last = next.catch(() => undefined);
    return next;
  }

  private async take(frame: number, like: Pick<Picture, "width" | "height"> | undefined): Promise<Picture> {
    await this.ready;
    const { source, canvas, fps } = this;
    // The middle of a frame, so that no rounding lands on the one before.
    const seconds = (frame + 0.5) / fps;
    if (source instanceof HTMLVideoElement && Math.abs(source.currentTime - seconds) > 0.25 / fps) {
      const there = heard(source, "seeked");
      source.currentTime = Math.min(seconds, Math.max(0, source.duration - 0.25 / fps));
      await there;
    }
    const [w, h] = source instanceof HTMLVideoElement ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
    const scale = Math.min(1, LONGEST / Math.max(w, h));
    canvas.width = like?.width ?? Math.max(2, Math.round(w * scale));
    canvas.height = like?.height ?? Math.max(2, Math.round(h * scale));
    const drawing = canvas.getContext("2d", { willReadFrequently: true });
    if (!drawing || w === 0) throw new Error("This browser can't show single frames.");
    const fill = like ? Math.max(canvas.width / w, canvas.height / h) : canvas.width / w;
    drawing.clearRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(source, (canvas.width - w * fill) / 2, (canvas.height - h * (like ? fill : canvas.height / h)) / 2, w * fill, h * (like ? fill : canvas.height / h));
    const { data } = drawing.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, data: new Uint8Array(data.buffer) };
  }

  close(): void {
    this.source.removeAttribute("src");
    if (this.source instanceof HTMLVideoElement) this.source.load();
  }
}

function heard(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = new AbortController();
    const timer = setTimeout(() => end(() => reject(new Error("This clip doesn't open here."))), LONGEST_WAIT_MS);
    const end = (settle: () => void): void => {
      clearTimeout(timer);
      stop.abort();
      settle();
    };
    target.addEventListener(name, () => end(resolve), { signal: stop.signal });
    target.addEventListener("error", () => end(() => reject(new Error("This clip doesn't open here."))), { signal: stop.signal });
  });
}

/** One for each file, as long as something shows it. */
export function useFrames(asset: Asset | undefined, fps: number): Frames | undefined {
  const [frames, setFrames] = useState<Frames>();
  const url = asset && fullOf(asset);
  const latest = useRef(asset);
  useEffect(() => {
    latest.current = asset;
  });
  useEffect(() => {
    if (!url || !latest.current) return undefined;
    const opened = new Frames(latest.current, url, fps);
    setFrames(opened);
    return () => {
      opened.close();
      setFrames(undefined);
    };
  }, [url, fps]);
  return frames;
}
