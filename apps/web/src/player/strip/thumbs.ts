import type { Film, Media, Segment } from "../../film";
import type { ResolveUrl } from "../audio/plan";

export type Thumb = ImageBitmap | HTMLCanvasElement | HTMLImageElement;

const HEIGHT = 112;
const LIMIT = 500;
/** One real frame for each second of a clip is plenty at this size. */
const STEP_SECONDS = 1;
const SEEK_TIMEOUT_MS = 1500;

type Want = { key: string; url: string; seconds: number };

/**
 * Small pictures for the strip. The poster shows at once, then real frames fill in
 * while nothing is playing. One hidden video does all the work.
 */
export class Thumbs {
  onLoad: (() => void) | undefined;
  private held = false;

  private readonly images = new Map<string, Thumb>();
  private readonly failed = new Set<string>();
  private readonly loading = new Set<string>();
  private wants: Want[] = [];
  private video: HTMLVideoElement | undefined;
  private working = false;
  private disposed = false;

  constructor(private readonly resolve: ResolveUrl) {}

  /** The best picture there is for a frame of a segment. Asking also puts it in the queue. */
  get(film: Film, segment: Segment, offset: number): Thumb | undefined {
    const { picture } = segment;
    if (picture.type === "card") return undefined;
    const media = film.media[picture.assetId];
    if (!media) return undefined;
    if (picture.type === "still") {
      return this.image(this.resolve(media, picture.assetId, "picture"));
    }
    const seconds = (picture.in + (picture.hold ? 0 : offset)) / film.fps;
    const step = Math.floor(seconds / STEP_SECONDS) * STEP_SECONDS;
    const url = this.resolve(media, picture.assetId, "picture");
    const key = `${url}#${step}`;
    const exact = this.images.get(key);
    if (exact) {
      this.images.delete(key);
      this.images.set(key, exact);
      return exact;
    }
    if (!this.failed.has(key)) this.wants.push({ key, url, seconds: step + STEP_SECONDS / 2 });
    return this.poster(media, picture.assetId);
  }

  /** Stands aside while something is moving, since both want the video decoder. */
  hold(held: boolean): void {
    this.held = held;
    if (!held) void this.work();
  }

  /** Call before a repaint, so only what is on screen now stays in the queue. */
  begin(): void {
    this.wants = [];
  }

  /** Call after a repaint. */
  end(): void {
    void this.work();
  }

  dispose(): void {
    this.disposed = true;
    this.wants = [];
    this.images.clear();
    this.video?.removeAttribute("src");
    this.video?.load();
    this.video = undefined;
  }

  private poster(media: Media, assetId: string): Thumb | undefined {
    return media.poster ? this.image(this.resolve(media, assetId, "poster")) : undefined;
  }

  private image(url: string): Thumb | undefined {
    const ready = this.images.get(url);
    if (ready || this.loading.has(url) || this.failed.has(url)) return ready;
    this.loading.add(url);
    const image = new Image();
    image.src = url;
    image
      .decode()
      .then(() => this.keep(url, shrink(image, image.naturalWidth, image.naturalHeight)))
      .catch(() => this.failed.add(url))
      .finally(() => this.loading.delete(url));
    return undefined;
  }

  private keep(key: string, thumb: Thumb): void {
    if (this.disposed) return;
    this.images.set(key, thumb);
    for (const old of this.images.keys()) {
      if (this.images.size <= LIMIT) break;
      this.images.delete(old);
    }
    this.onLoad?.();
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    while (!this.disposed && !this.held) {
      // Finish the file that is open before starting another.
      const open = this.video?.dataset.url;
      const index = Math.max(0, this.wants.findIndex((want) => want.url === open));
      const [want] = this.wants.splice(index, 1);
      if (!want) break;
      if (this.images.has(want.key)) continue;
      const thumb = await this.grab(want);
      if (thumb) this.keep(want.key, thumb);
      else this.failed.add(want.key);
    }
    this.working = false;
  }

  private async grab({ url, seconds }: Want): Promise<Thumb | undefined> {
    this.video ??= hiddenVideo();
    const { video } = this;
    if (video.dataset.url !== url) {
      video.dataset.url = url;
      video.src = url;
      if (!(await arrives(video, "loadedmetadata"))) return undefined;
    }
    const landed = arrives(video, "seeked");
    video.currentTime = Math.min(seconds, Math.max(0, video.duration - 0.05));
    if (!(await landed) || video.readyState < 2) return undefined;
    return shrink(video, video.videoWidth, video.videoHeight);
  }
}

function hiddenVideo(): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  return video;
}

function arrives(target: EventTarget, name: string): Promise<boolean> {
  return new Promise((done) => {
    const finish = (ok: boolean) => (): void => {
      clearTimeout(timer);
      target.removeEventListener(name, yes);
      target.removeEventListener("error", no);
      done(ok);
    };
    const yes = finish(true);
    const no = finish(false);
    const timer = setTimeout(no, SEEK_TIMEOUT_MS);
    target.addEventListener(name, yes);
    target.addEventListener("error", no);
  });
}

function shrink(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.height = HEIGHT;
  canvas.width = Math.max(1, Math.round((HEIGHT * width) / Math.max(1, height)));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
