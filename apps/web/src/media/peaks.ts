import { useEffect, useState } from "react";
import * as z from "zod/mini";
import { mediaUrl } from "./address";

const file = z.object({ perSecond: z.number(), values: z.array(z.number()) });

/** Enough bars for the widest place a waveform is drawn. Each is 0 to 1. */
const BARS = 220;

const known = new Map<string, Promise<number[] | null>>();

/** The loudest moment in each slice, scaled so a quiet recording can still be read. */
export function barsFrom(values: readonly number[], bars = BARS): number[] {
  if (values.length === 0) return [];
  const loudest = values.reduce((most, value) => Math.max(most, value), 1);
  return Array.from({ length: Math.min(bars, values.length) }, (_, bar, count = Math.min(bars, values.length)) => {
    let peak = 0;
    const end = Math.max(((bar + 1) * values.length) / count, (bar * values.length) / count + 1);
    for (let at = Math.floor((bar * values.length) / count); at < end && at < values.length; at += 1) peak = Math.max(peak, values[at] ?? 0);
    return peak / loudest;
  });
}

function load(sha256: string): Promise<number[] | null> {
  const asked =
    known.get(sha256) ??
    fetch(mediaUrl(sha256))
      .then(async (response) => barsFrom(file.parse(await response.json()).values))
      .catch(() => {
        known.delete(sha256);
        return null;
      });
  known.set(sha256, asked);
  return asked;
}

/** The shape of a sound, or null until the studio has measured it. */
export function useBars(sha256: string | undefined): number[] | null {
  const [bars, setBars] = useState<number[] | null>(null);
  useEffect(() => {
    let wanted = true;
    setBars(null);
    if (sha256) void load(sha256).then((found) => wanted && setBars(found));
    return () => {
      wanted = false;
    };
  }, [sha256]);
  return bars;
}
