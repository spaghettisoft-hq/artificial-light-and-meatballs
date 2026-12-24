import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReveal } from "./reveal";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("has the words out on time on a device that is too slow for every step", () => {
  vi.useFakeTimers();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { result, rerender } = renderHook(({ length }) => useReveal(length, true), { initialProps: { length: 110 } });
  const step = (ms: number) => {
    now += ms;
    act(() => vi.advanceTimersToNextTimer());
  };
  expect(result.current).toBe(0);
  // Each step takes ten times as long as it should.
  step(330);
  expect(result.current).toBe(33);
  for (let time = 0; time < 3; time += 1) step(330);
  expect(result.current).toBe(110);
  // The next words start from there.
  rerender({ length: 220 });
  expect(result.current).toBe(110);
  step(550);
  expect(result.current).toBe(165);
});
