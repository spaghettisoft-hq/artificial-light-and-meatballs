import { LOGOS } from "./logos.ts";

type Billing = "subscription" | "free" | "metered" | "quoted";
type Provider = { id: string; label: string; billing: { kind: Billing }; enabledByDefault?: boolean };

/** By what somebody pays with, because that is what they want to know. */
const ROWS: readonly { billing: Billing; title: string; about: string; first?: string }[] = [
  { billing: "subscription", title: "Your plans", about: "Writing and revisions. ChatGPT also draws. No extra bill." },
  { billing: "free", title: "Your computer", about: "Rough cuts, 3D previews, voices, dictation and export. Ollama and LM Studio write. Always free.", first: '<li><img src="../web/public/icons/icon-128.png" alt="" width="40" height="40" /><span>ALM’s own tools</span></li>' },
  { billing: "metered", title: "Your API keys", about: "Pay as you go for writing. ALM checks the estimated cost against your monthly cap." },
  { billing: "quoted", title: "Your credits", about: "Video, pictures and finished voices, quoted first. Video comes from Higgsfield or fal.ai." },
];

/** What people call it, where the registry has the name of a program or says "API" beside one that is a plan. */
const nameOf = ({ id, label }: Provider): string => (id === "codex" ? "ChatGPT" : label.replace(/ API$/, ""));

const escape = (text: string): string => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);

/** A provider that is new has no logo here yet. Its first letter stands in, so nothing on the page waits for one. */
const markOf = (provider: Provider): string => LOGOS[provider.id] ?? `<b class="letter" aria-hidden="true">${escape(nameOf(provider).slice(0, 1))}</b>`;

export function providersHtml(registry: unknown): string {
  const { providers } = registry as { providers: Provider[] };
  return ROWS.map(({ billing, title, about, first = "" }) => {
    const items = providers.filter((one) => one.billing.kind === billing && one.enabledByDefault !== false).map((one) => `<li>${markOf(one)}<span>${escape(nameOf(one))}</span></li>`);
    return `<div class="pay"><div><h3>${title}</h3><p>${about}</p></div><ul>${first}${items.join("")}</ul></div>`;
  }).join("\n");
}
