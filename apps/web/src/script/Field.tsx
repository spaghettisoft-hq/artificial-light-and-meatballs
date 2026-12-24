import type { ReactNode } from "react";
import { EditableText } from "../shell/EditableText";
import { useSelect } from "../store";
import { useScript, useScriptUi } from "./ui-state";

type FieldProps = {
  id: string;
  label: string;
  placeholder?: string;
  readOnly: boolean;
  onText?: (text: string, base: string) => boolean;
  also?: (text: string) => Record<string, unknown>;
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  children?: ReactNode;
} & ({ kind: "scene"; field: "title" | "action" | "sound" } | { kind: "beat"; field: "speaker" | "line" | "action" });

/** One piece of the script. It types like a page and saves by itself. */
export function Field({ kind, id, field, label, placeholder = "", readOnly, onText, also, onKeyDown, children }: FieldProps) {
  const { onKeyDown: pageKeys, onPaste, ui } = useScript();
  const isEmpty = useSelect((store) => !(kind === "scene" ? store.get("scene", id)?.data[field] : store.get("beat", id)?.data[field]));
  const common = {
    id,
    label,
    placeholder,
    readOnly,
    multiline: true,
    onPaste,
    onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      onKeyDown?.(event);
      if (!event.defaultPrevented) pageKeys(event);
    },
    ...(onText && { onText }),
    ...(also && { also }),
  };
  return (
    <div className={`field field-${field}`} data-field={field} data-kind={kind} data-id={id} data-empty={isEmpty ? "" : undefined} onBlur={() => isEmpty && ui.unwant(id, field)}>
      {kind === "scene" ? <EditableText kind="scene" field={field} {...common} /> : <EditableText kind="beat" field={field} {...common} />}
      {children}
    </div>
  );
}

/** Optional text shows once it says something, or when he asks for it. */
export function useShown(id: string, field: string, value: string | undefined): boolean {
  const wanted = useScriptUi((ui) => ui.wants(id, field));
  return wanted || Boolean(value);
}
