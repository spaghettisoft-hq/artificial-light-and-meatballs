import { useEffect, useRef, useState } from "react";
import { clockText, fullOf, posterOf, speaker, typeText, usePlaying, Wave } from "../media";
import { elementAloud } from "../media/own-sound";
import { useReducedMotion } from "../motion";
import type { EntityOf } from "../protocol";
import { useCommands } from "../shell/commands";
import { useStore } from "../store";
import { formatTimecode, IconButton, Slider } from "../ui";
import { BareButton } from "../ui/Button";
import { FileText, Pause, Play, Volume2, VolumeX } from "../ui/icons";

/** One file at full size, on black. */
export function Exhibit({ asset }: { asset: EntityOf<"asset"> }) {
  const { media } = asset.data;
  if (media === "video") return <Clip key={asset.id} asset={asset} />;
  if (media === "audio") return <Sound key={asset.id} asset={asset} />;
  if (media === "document") return <Paper key={asset.id} asset={asset} />;
  return <Still key={asset.id} asset={asset} />;
}

function Still({ asset }: { asset: EntityOf<"asset"> }) {
  const [ready, setReady] = useState(false);
  const poster = posterOf(asset.data);
  const full = fullOf(asset.data) ?? undefined;
  return (
    <>
      {poster && !ready && <img className="exhibit-media" src={poster} alt="" />}
      <img className="exhibit-media" src={full} alt={asset.data.name} onLoad={() => setReady(true)} draggable={false} />
    </>
  );
}

/** Kept between clips, so asking for sound once is enough while looking through a few. */
let wantsSound = false;

/** Moves at once and silently. Sound waits until it is asked for. */
function Clip({ asset }: { asset: EntityOf<"asset"> }) {
  const store = useStore();
  const video = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(reduced);
  const [muted, setMuted] = useState(!wantsSound);
  const [at, setAt] = useState(0);
  const { data, id } = asset;
  const source = fullOf(data) ?? store.uploads.localPicture(id);
  const length = data.durationMs ? data.durationMs / 1000 : video.current?.duration || 0;
  const toggle = () => {
    const element = video.current;
    if (element?.paused) void element.play().catch(() => setPaused(true));
    else element?.pause();
  };
  useCommands([{ id: "preview-play", title: "Play or pause", group: "Preview", keys: "k", keyOnly: true, run: toggle }]);
  useFrames(video, setAt);
  useEffect(() => (video.current && source ? elementAloud(video.current) : undefined), [source]);
  if (!source) return <p className="exhibit-wait">The studio is taking the sound out. This will only be a moment.</p>;
  return (
    <>
      <video
        ref={video}
        className="exhibit-media"
        src={source}
        poster={posterOf(data) ?? undefined}
        autoPlay={!reduced}
        // Until the studio has taken the sound out, this may be the original.
        muted={muted || data.silentOnly}
        loop
        playsInline
        aria-label={data.name}
        onClick={toggle}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
      />
      <div className="exhibit-controls">
        <IconButton label={paused ? "Play" : "Pause"} keys="k" icon={paused ? <Play /> : <Pause />} onClick={toggle} />
        <Slider
          label="Place in the clip"
          value={at}
          max={length || 1}
          step={0.01}
          format={(value) => formatTimecode(value * (data.fps ?? 24), data.fps ?? 24)}
          onChange={(value) => {
            if (video.current) video.current.currentTime = value;
            setAt(value);
          }}
        />
        <span className="data">{formatTimecode(at * (data.fps ?? 24), data.fps ?? 24)}</span>
        {!data.silentOnly && (
          <IconButton
            label={muted ? "Turn the sound on" : "Turn the sound off"}
            icon={muted ? <VolumeX /> : <Volume2 />}
            onClick={() => {
              wantsSound = muted;
              setMuted(!muted);
            }}
          />
        )}
      </div>
    </>
  );
}

/** Follows a playing clip once a frame. */
function useFrames(video: React.RefObject<HTMLVideoElement | null>, tell: (seconds: number) => void): void {
  useEffect(() => {
    let frame = 0;
    const look = () => {
      if (video.current && !video.current.paused) tell(video.current.currentTime);
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [video, tell]);
}

function Sound({ asset }: { asset: EntityOf<"asset"> }) {
  const { id, data } = asset;
  const playing = usePlaying(id);
  const source = fullOf(data);
  const toggle = () => source && speaker.toggle(id, source);
  useCommands([{ id: "preview-play", title: "Play or pause", group: "Preview", keys: "k", keyOnly: true, run: toggle }]);
  const seconds = playing?.seconds ?? 0;
  return (
    <div className="exhibit-sound">
      <BareButton
        type="button"
        className="exhibit-wave"
        aria-label="Play from here"
        onClick={(event) => {
          const { left, width } = event.currentTarget.getBoundingClientRect();
          const spot = event.detail === 0 ? 0 : (event.clientX - left) / width;
          if (playing) speaker.seek(spot);
          else if (source) speaker.play(id, source, spot);
        }}
      >
        <Wave id={id} peaks={data.derived.peaks} />
      </BareButton>
      <div className="exhibit-controls">
        <IconButton label={playing && !playing.paused ? "Pause" : "Play"} keys="k" icon={playing && !playing.paused ? <Pause /> : <Play />} onClick={toggle} />
        <span className="data">
          {clockText(seconds * 1000)} / {clockText(data.durationMs ?? (playing?.length ?? 0) * 1000)}
        </span>
      </div>
    </div>
  );
}

const LONGEST_TEXT = 200_000;

function Paper({ asset }: { asset: EntityOf<"asset"> }) {
  const { data } = asset;
  const source = fullOf(data);
  const [text, setText] = useState<string | null>(null);
  const readable = /^text\/|json|subrip|xml|shellscript/.test(data.mime) || /\.(md|txt|srt|csv|json|sh|vtt)$/i.test(data.name);
  useEffect(() => {
    if (!readable || !source) return undefined;
    const line = new AbortController();
    fetch(source, { signal: line.signal })
      .then((response) => response.text())
      .then((all) => setText(all.slice(0, LONGEST_TEXT)))
      .catch(() => undefined);
    return () => line.abort();
  }, [readable, source]);
  if (data.mime === "application/pdf" && source) return <iframe className="exhibit-page" src={source} title={data.name} />;
  if (text !== null) return <pre className="exhibit-text">{text}</pre>;
  return (
    <div className="exhibit-paper">
      <FileText />
      <b>{typeText(data)}</b>
      {!readable && <p>This opens in another app. Download it from the menu.</p>}
    </div>
  );
}
