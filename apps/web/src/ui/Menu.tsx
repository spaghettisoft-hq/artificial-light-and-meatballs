import { type ReactNode, useCallback, useRef, useState } from "react";
import { IconButton } from "./Button";
import { does } from "./is";
import { KeyHint } from "./KeyHint";
import { Popover } from "./Popover";
import type { Placement } from "./place";

export type MenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  keys?: string;
  /** Quiet words at the end, such as how many there are. */
  detail?: string;
  /** Marks the current choice in a set. */
  checked?: boolean;
  danger?: boolean;
  /** Turns on and off without closing the menu, for choosing several. */
  toggles?: boolean;
  /** Starts a new group with a quiet line above. */
  divide?: boolean;
  /** What it does, when only the director may choose it. */
  isTheirs?: string;
  onSelect: () => void;
};

type MenuProps = Placement & {
  label: string;
  items: readonly MenuItem[];
  icon: ReactNode;
};

/** A button that opens a list of actions. */
export function MenuButton({ label, items, icon, ...placement }: MenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <IconButton
        ref={button}
        label={label}
        icon={icon}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      />
      <MenuList open={open} onClose={close} anchor={button} label={label} items={items} {...placement} />
    </>
  );
}

type MenuListProps = Placement & {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  items: readonly MenuItem[];
};

export function MenuList({ open, onClose, anchor, label, items, ...placement }: MenuListProps) {
  const typed = useRef({ text: "", at: 0 });

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")];
    const at = buttons.findIndex((button) => button === document.activeElement);
    const focus = (index: number) => {
      event.preventDefault();
      buttons[(index + buttons.length) % buttons.length]?.focus();
    };
    if (event.key === "ArrowDown") focus(at + 1);
    else if (event.key === "ArrowUp") focus(at - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(-1);
    else if (event.key === "Tab") onClose();
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && event.key !== " ") {
      const now = performance.now();
      const text = (now - typed.current.at < 600 ? typed.current.text : "") + event.key.toLowerCase();
      typed.current = { text, at: now };
      const match = buttons.findIndex((button) => button.textContent?.toLowerCase().startsWith(text));
      if (match >= 0) focus(match);
    }
  };

  return (
    <Popover
      open={open}
      onClose={onClose}
      anchor={anchor}
      label={label}
      role="menu"
      className="menu"
      onKeyDown={onKeyDown}
      {...placement}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role={item.toggles ? "menuitemcheckbox" : item.checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={item.checked}
          tabIndex={-1}
          className="menu-item"
          data-autofocus={item.checked ? "" : undefined}
          data-danger={item.danger ? "" : undefined}
          data-divide={item.divide ? "" : undefined}
          {...(item.isTheirs && does(item.isTheirs, { isFinal: true }))}
          onPointerMove={(event) => event.currentTarget.focus({ preventScroll: true })}
          onClick={() => {
            if (!item.toggles) onClose();
            item.onSelect();
          }}
        >
          {item.icon}
          <span>{item.label}</span>
          {item.detail && <span className="menu-detail">{item.detail}</span>}
          {item.keys && <KeyHint keys={item.keys} />}
        </button>
      ))}
    </Popover>
  );
}
