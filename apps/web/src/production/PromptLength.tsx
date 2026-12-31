import { promptLengthWarning } from "./prompt";

/** Warns when a video prompt passes the length where models begin ignoring details at the end. */
export function PromptLength({ prompt }: { prompt: string }) {
  const warning = promptLengthWarning(prompt);
  if (!warning) return null;
  return (
    <p className="prompt-added" role="status">
      <b>Long prompt</b> {warning.chars.toLocaleString("en-US")} characters. Video models often drop details past {warning.limit.toLocaleString("en-US")} — tighten the shot or notes if something goes missing.
    </p>
  );
}
