import { type ReactNode, useEffect, useRef } from "react";

type OverlayProps = {
  open: boolean;
  onClose: () => void;
  label: string;
  className: string;
  children: ReactNode;
};

/** A surface over everything for finding, capturing and the key sheet. Never for editing. */
export function Overlay({ open, onClose, label, className, children }: OverlayProps) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={element}
      className={`overlay ${className}`}
      aria-label={label}
      onClose={onClose}
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      {open && children}
    </dialog>
  );
}
