// Downloads the voice models ahead of time: node engines/voice/install.ts
import { ensureModel, KOKORO, modelFolder, PARAKEET } from "./model.ts";

for (const model of [KOKORO, PARAKEET]) await ensureModel(model);
console.log(`The voice models are in ${modelFolder()}.`);
