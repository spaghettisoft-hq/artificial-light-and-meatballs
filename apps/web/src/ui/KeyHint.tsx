import { keyLabels } from "./keys";

/** Shows a shortcut, such as "mod+k". */
export function KeyHint({ keys }: { keys: string }) {
  return (
    <kbd className="key-hint">
      {keyLabels(keys).map((label) => (
        <span key={label}>{label}</span>
      ))}
    </kbd>
  );
}
