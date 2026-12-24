import { KeyHint } from "../ui";
import { type Command, holderOf, keysOf, useAllCommands } from "./commands";
import { Overlay } from "./Overlay";

/** Every key that works right now, from the same list that makes them work. */
export function KeySheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const groups = new Map<string, Command[]>();
  const all = useAllCommands();
  // A key that something else holds right now does not do what this row says.
  const working = (command: Command) => keysOf(command).filter((key) => holderOf(key, all) === command);
  for (const command of all) {
    if (working(command).length > 0) groups.set(command.group, [...(groups.get(command.group) ?? []), command]);
  }
  return (
    <Overlay open={open} onClose={onClose} label="Keyboard shortcuts" className="key-sheet">
      <div className="key-sheet-body">
        <div className="key-sheet-columns">
        {[...groups].map(([group, commands]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {commands.map((command) => (
                <div key={command.id}>
                  <dt>{command.title}</dt>
                  <dd>
                    <Keys all={working(command)} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        </div>
      </div>
    </Overlay>
  );
}

/** Ten number keys read better as "1 to 0". */
function Keys({ all }: { all: readonly string[] }) {
  const [first, last] = [all[0], all.at(-1)];
  if (all.length <= 4 || !first || !last) return all.map((keys) => <KeyHint key={keys} keys={keys} />);
  return (
    <>
      <KeyHint keys={first} /> to <KeyHint keys={last} />
    </>
  );
}
