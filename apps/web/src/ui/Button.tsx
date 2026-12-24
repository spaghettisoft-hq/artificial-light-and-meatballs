import { Button as SdkButton, type ButtonProps as SdkButtonProps } from "@ui-sdk/react/button";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { KeyHint } from "./KeyHint";

/** The UI SDK's button. It would hold a press back while a promise that its handler gave runs, and keep an error to itself. This one does neither. */
function Press({ onClick, ...rest }: ComponentProps<"button">) {
  const press = (event: MouseEvent<HTMLElement>): void => {
    try {
      onClick?.(event as MouseEvent<HTMLButtonElement>);
    } catch (error) {
      reportError(error);
      throw error;
    }
  };
  // To the SDK, undefined is the same as left out. Only its types say otherwise.
  const given = rest as Omit<SdkButtonProps, "onClick">;
  return <SdkButton {...given} onClick={press} />;
}

type ButtonProps = Omit<ComponentProps<"button">, "children"> & {
  children: ReactNode;
  /** One "primary" per screen. */
  look?: "primary" | "plain" | "quiet";
  icon?: ReactNode;
  keys?: string;
};

export function Button({ look = "plain", icon, keys, children, className = "", ...rest }: ButtonProps) {
  return (
    <Press className={`button button-${look} ${className}`} {...rest}>
      {icon}
      <span>{children}</span>
      {keys && <KeyHint keys={keys} />}
    </Press>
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
    <Press
      className={`icon-button ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      data-tip={label}
      data-tip-keys={keys}
      {...rest}
    >
      {icon}
    </Press>
  );
}
