import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoSlot } from "./video-slot";

/** A video that loads at once, but only finishes a seek when the test says so. */
function openSlot() {
  const slot = new VideoSlot(document);
  const { element } = slot;
  const seeks: number[] = [];
  const load = vi.spyOn(element, "load").mockImplementation(() => undefined);
  vi.spyOn(element, "pause").mockImplementation(() => undefined);
  Object.defineProperty(element, "readyState", { value: 4 });
  Object.defineProperty(element, "currentTime", { get: () => seeks.at(-1) ?? 0, set: (at: number) => seeks.push(at) });
  slot.load("clip", "/clip.mp4", 24, undefined);
  load.mockClear();
  return { slot, seeks, load, land: () => element.dispatchEvent(new Event("seeked")) };
}

describe("a seek that the browser drops", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is asked for again, and then the file is opened afresh", () => {
    const { slot, seeks, load } = openSlot();
    slot.park(12);
    expect(seeks).toHaveLength(1);
    vi.advanceTimersByTime(950);
    expect(seeks).toEqual([seeks[0], seeks[0]]);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(950);
    expect(load).toHaveBeenCalledOnce();
    slot.dispose();
  });

  it("is left alone when it lands, however many came before it", () => {
    const { slot, seeks, load, land } = openSlot();
    for (const frame of [3, 9, 40]) slot.park(frame);
    // Only the first has gone out. The rest wait for it, and only the last of them counts.
    expect(seeks).toHaveLength(1);
    land();
    land();
    vi.advanceTimersByTime(5000);
    expect(seeks).toHaveLength(2);
    expect(slot.ready).toBe(true);
    expect(load).not.toHaveBeenCalled();
    slot.dispose();
  });

  it("does not keep trying for ever, or after the slot is gone", () => {
    const { slot, seeks } = openSlot();
    slot.park(12);
    vi.advanceTimersByTime(60_000);
    const count = seeks.length;
    expect(count).toBeLessThanOrEqual(4);
    slot.park(20);
    slot.dispose();
    vi.advanceTimersByTime(60_000);
    expect(seeks.length).toBeLessThanOrEqual(count + 1);
  });
});
