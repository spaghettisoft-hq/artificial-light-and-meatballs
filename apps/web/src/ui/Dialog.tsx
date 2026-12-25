import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { type ReactNode, useEffect, useId, useRef } from "react";
import type { Unit } from "../protocol/providers";
import { does } from "./is";
import { Button } from "./Button";
import { dialog as primitive } from "./primitives";

type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Says exactly what happens, such as "Spend 42 credits". */
  confirm: string;
  /** What the yes buys, in hundredths of `unit`. */
  cost?: number | undefined;
  unit?: Unit | undefined;
  onConfirm: () => void;
  /** False while something it needs, such as a price, is on its way. */
  ready?: boolean;
  /** A real no, for a request that somebody else made. */
  decline?: { label: string; onDecline: () => void };
};

/**
 * For spending and publishing only. Everything else edits in place and undoes with Cmd+Z.
 * Focus starts on Cancel, so a stray Return never spends money.
 */
export function Dialog({ open, onClose, title, children, confirm, cost, unit, onConfirm, ready = true, decline }: DialogProps) {
  const element = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const handle = usePrimitive(primitive, { open, onOpenChange: (next) => !next && onClose() });

  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // Safari would start on the first control instead.
      cancel.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return usePart(
    handle,
    "content",
    {},
    {
      ref: element,
      className: "dialog",
      "aria-labelledby": titleId,
      onClose,
      onPointerDown: (event) => event.target === event.currentTarget && onClose(),
      children: open && (
        <div className="dialog-body">
          <h2 id={titleId}>{title}</h2>
          <div className="dialog-text">{children}</div>
          <div className="dialog-actions">
            {decline && (
              <Button look="quiet" className="dialog-decline" onClick={decline.onDecline}>
                {decline.label}
              </Button>
            )}
            <Button ref={cancel} look="quiet" autoFocus onClick={onClose}>
              Cancel
            </Button>
            <Button look="primary" disabled={!ready} onClick={onConfirm} {...does(`Says yes to this: ${title}`, { cost: cost ?? "unknown", unit })}>
              {confirm}
            </Button>
          </div>
        </div>
      ),
    },
    "dialog",
  );
}
