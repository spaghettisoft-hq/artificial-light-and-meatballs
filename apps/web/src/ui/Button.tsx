import { Button as SdkButton, type ButtonProps as SdkButtonProps } from "@ui-sdk/react/button";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { KeyHint } from "./KeyHint";

/**
 * A plain <button> that brings no look and no markup of its own, for a control that a room draws itself. Import it from
 * this file. It is the UI SDK's button, so an agent sees it, and `does` says what an agent has to leave to a person.
 * The SDK's would hold a press back while a promise that its handler gave runs, and keep an error to itself. This one does neither.
 */
export function BareButton({ onClick, ...rest }: ComponentProps<"button">) {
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
    <BareButton className={`button button-${look} ${className}`} {...rest}>
      {icon}
      <span>{children}</span>
      {keys && <KeyHint keys={keys} />}
    </BareButton>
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
    <BareButton
      className={`icon-button ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      data-tip={label}
      data-tip-keys={keys}
      {...rest}
    >
      {icon}
    </BareButton>
  );
}
