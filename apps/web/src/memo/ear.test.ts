import { expect, it, vi } from "vitest";
import { openEar } from "./ear";
import { Room } from "./own";

it("starts over when he plugs something in or out, also while no microphone is on", async () => {
  const devices = Object.assign(new EventTarget(), { getUserMedia: undefined });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
  const forget = vi.spyOn(Room.prototype, "forget");
  // There is no microphone here, so this one closes at once.
  const listen = () => openEar({ onSound: () => undefined, onOver: () => undefined, onLost: () => undefined }).catch(() => undefined);
  await listen();
  await listen();
  devices.dispatchEvent(new Event("devicechange"));
  expect(forget).toHaveBeenCalledOnce();
});
