import { useRef, useState } from "react";
import { DraftText } from "../shell/DraftText";
import { useStore } from "../store";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus, X } from "../ui/icons";
import { inkOn, readHex } from "./ink";
import type { KitProps } from "./Kit";

/** The palette as one band. A click copies a color. Its name and its number are edited under it. */
export function Colors({ kit, readOnly, write }: KitProps) {
  const store = useStore();
  const { colors } = kit.data;
  const [copied, setCopied] = useState<number | null>(null);
  const timer = useRef(0);
  const copy = (hex: string, index: number) => {
    navigator.clipboard.writeText(hex).then(
      () => {
        window.clearTimeout(timer.current);
        setCopied(index);
        timer.current = window.setTimeout(() => setCopied(null), 1100);
      },
      () => store.say(`This browser would not copy it. It is ${hex}.`),
    );
  };
  const change = (index: number, update: Partial<(typeof colors)[number]>) =>
    write("Edit a color", { colors: colors.map((each, at) => (at === index ? { ...each, ...update } : each)) });
  return (
    <section className="kit-colors" aria-label="Colors">
      <ul>
        {colors.map(({ name, hex }, index) => (
          // A color has no ID, and two may share a name.
          <li key={index}>
            <BareButton type="button" style={{ backgroundColor: hex, color: inkOn(hex) }} aria-label={`Copy ${name}, ${hex}`} onClick={() => copy(hex, index)}>
              <span data-shown={copied === index ? "" : undefined}>{copied === index ? "Copied" : "Copy"}</span>
            </BareButton>
            <div>
              <b>
                <DraftText name={`kit.${kit.id}.color.${index}`} label="Color name" value={name} readOnly={readOnly} onFinish={(next) => change(index, { name: next })} />
              </b>
              <span className="data">
                <DraftText
                  name={`kit.${kit.id}.hex.${index}`}
                  label={`${name} in hex`}
                  value={hex.toUpperCase()}
                  readOnly={readOnly}
                  onFinish={(text) => {
                    const next = readHex(text);
                    if (next) change(index, { hex: next });
                    else store.say(`“${text}” is not a color. Write it like ${hex.toUpperCase()}.`);
                  }}
                />
              </span>
              {!readOnly && (
                <IconButton label={`Take out ${name}`} icon={<X />} onClick={() => write("Take out a color", { colors: colors.filter((_, at) => at !== index) })} />
              )}
            </div>
          </li>
        ))}
        {!readOnly && (
          <li className="kit-color-new">
            <label data-tip="Add a color">
              <Plus />
              <span className="sr-only">Add a color</span>
              <NewColor onAdd={(hex) => write("Add a color", { colors: [...colors, { name: "New color", hex }] })} />
            </label>
          </li>
        )}
      </ul>
    </section>
  );
}

/** The browser's own color picker. It reports every move, so this waits until it closes. */
function NewColor({ onAdd }: { onAdd: (hex: string) => void }) {
  const add = useRef(onAdd);
  add.current = onAdd;
  const listen = useRef((element: HTMLInputElement | null) => {
    const done = () => element && add.current(readHex(element.value) ?? "");
    // React's onChange is the native `input` event. The native `change` is the one that means "done".
    element?.addEventListener("change", done);
    return () => element?.removeEventListener("change", done);
  });
  return <input type="color" ref={listen.current} />;
}
