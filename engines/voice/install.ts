// Downloads the voice and dictation models chosen on this computer, or the recommended ones: node engines/voice/install.ts
import { loadCatalog } from "../tools/catalog.ts";
import { toolsFolder } from "../tools/folder.ts";
import { install, withNeeds } from "../tools/install.ts";
import { resolveSelectedStt, resolveSelectedTts } from "../tools/select.ts";

const { entries, problems } = await loadCatalog();
for (const problem of problems) console.warn(problem);
const chosen = [await resolveSelectedTts(), await resolveSelectedStt()].flatMap((one) => (one ? withNeeds(one, entries) : []));
for (const entry of chosen) await install(entry);
console.log(chosen.length > 0 ? `${chosen.map(({ name }) => name).join(", ")}: in ${toolsFolder()}.` : "Local models are turned off, so there is nothing to install.");
