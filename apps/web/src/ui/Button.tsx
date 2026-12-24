import type { ComponentProps, ReactNode } from "react";
import { KeyHint } from "./KeyHint";

type ButtonProps = Omit<ComponentProps<"button">, "children"> & {
  children: ReactNode;
  /** One "primary" per screen. */
  look?: "primary" | "plain" | "quiet";
  icon?: ReactNode;
  keys?: string;
};

export function Button({ look = "plain", icon, keys, children, className = "", ...rest }: ButtonProps) {
  return (
    <button type="button" className={`button button-${look} ${className}`} {...rest}>
      {icon}
      <span>{children}</span>
      {keys && <KeyHint keys={keys} />}
    </button>
  );
}

type IconButtonProps = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
  /** Names the button for screen readers and in the tooltip. */
  label: string;
  icon: ReactNode;
  keys?: string;
  pressed?: boolean;
};

export function IconButton({ label, icon, keys, pressed, className = "", ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      data-tip={label}
      data-tip-keys={keys}
      {...rest}
    >
      {icon}
    </button>
  );
}
