import { digest } from "./digest";
import type { HashReply } from "./hash";

const reply = (message: HashReply) => self.postMessage(message);

self.onmessage = ({ data }: MessageEvent<Blob>) => {
  digest(data, (fraction) => reply({ fraction })).then(
    (sha256) => reply({ sha256 }),
    () => reply({ failed: true }),
  );
};
