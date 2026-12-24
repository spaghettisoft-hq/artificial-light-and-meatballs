// Runs beside the page, on the sound thread, and passes on what the microphone hears. It plays nothing.
registerProcessor(
  "alm-ear",
  class extends AudioWorkletProcessor {
    held = new Float32Array(2048);
    count = 0;

    constructor() {
      super();
      // He stopped. What it still holds is the end of his last word. The empty answer says that this was all.
      this.port.onmessage = () => {
        this.send();
        this.port.postMessage(null);
      };
    }

    process([input]) {
      const sound = input?.[0];
      if (!sound) return true;
      if (this.count + sound.length > this.held.length) this.send();
      this.held.set(sound, this.count);
      this.count += sound.length;
      return true;
    }

    send() {
      if (this.count > 0) this.port.postMessage(this.held.slice(0, this.count));
      this.count = 0;
    }
  },
);
