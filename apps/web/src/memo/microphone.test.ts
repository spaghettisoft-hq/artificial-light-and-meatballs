import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openMicrophone } from "./microphone";

type Processor = { port: Port; process: (inputs: Float32Array[][]) => boolean };
type Port = { onmessage: ((event: { data: unknown }) => void) | null; postMessage: (data: unknown) => void };

/** The two ends of a message port. A message takes a moment, as between two threads. */
function ports(): [Port, Port] {
  const make = (): Port => ({ onmessage: null, postMessage: () => undefined });
  const [page, thread] = [make(), make()];
  page.postMessage = (data) => void setTimeout(() => thread.onmessage?.({ data }), 1);
  thread.postMessage = (data) => void setTimeout(() => page.onmessage?.({ data }), 1);
  return [page, thread];
}

let processor: Processor;
let isAnswering = true;
const track = Object.assign(new EventTarget(), { stop: vi.fn() });
const closed = vi.fn();

beforeEach(() => {
  isAnswering = true;
  const source = readFileSync(join(import.meta.dirname, "ear.worklet.js"), "utf8");
  class Node {
    readonly port: Port;
    connect = () => undefined;
    constructor() {
      const [page, thread] = ports();
      this.port = page;
      class AudioWorkletProcessor {
        port = thread;
      }
      const register = (_name: string, Ear: new () => Processor) => (processor = new Ear());
      // The sound thread's own code, as the browser would load it.
      new Function("registerProcessor", "AudioWorkletProcessor", source)(register, AudioWorkletProcessor);
      if (!isAnswering) thread.onmessage = null;
    }
  }
  class Context {
    sampleRate = 16_000;
    destination = {};
    audioWorklet = { addModule: async () => undefined };
    resume = async () => undefined;
    close = async () => void closed();
    createMediaStreamSource = () => ({ connect: () => undefined });
  }
  vi.stubGlobal("AudioWorkletNode", Node);
  vi.stubGlobal("AudioContext", Context);
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

it("hands on the end of his last word when he stops right after it", async () => {
  let heard = 0;
  const microphone = await openMicrophone({ onSound: (samples) => (heard += samples.length), onLost: () => undefined });
  // One full piece is on its way to the page, and most of another is still held.
  for (let block = 0; block < 31; block++) processor.process([[new Float32Array(128).fill(0.3)]]);
  const stopped = microphone.stop();
  // The end of it is still in the wire, so the microphone can't close yet.
  expect(track.stop).not.toHaveBeenCalled();
  processor.process([[new Float32Array(128).fill(0.3)]]);
  await stopped;
  expect(track.stop).toHaveBeenCalled();
  // All but the few samples the filter waits for.
  expect(heard).toBeGreaterThan(32 * 128 - 16);
  expect(closed).toHaveBeenCalledOnce();
});

it("doesn't wait forever for a sound thread that is gone", async () => {
  isAnswering = false;
  const microphone = await openMicrophone({ onSound: () => undefined, onLost: () => undefined });
  await microphone.stop();
  expect(closed).toHaveBeenCalledOnce();
});
