import { useCommands } from "../shell/commands";
import { Button } from "../ui";

type NextProps = { children: string; onPress: () => void; isOff?: boolean };

/** The one way on from a step. Return does the same, unless somebody is typing. */
export function Next({ children, onPress, isOff = false }: NextProps) {
  useCommands(isOff ? [] : [{ id: "welcome-next", title: children, group: "Setup", keys: "enter", keyOnly: true, run: onPress }]);
  return (
    <Button look="primary" keys="enter" disabled={isOff} onClick={onPress}>
      {children}
    </Button>
  );
}
