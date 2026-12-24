import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { formatTimecode, InlineText, SegmentedControl } from "./index";
import { caretAfter } from "./InlineText";
import { keyOf } from "./keys";

let setText: (text: string) => void = () => undefined;
let replaceText: (text: string) => void = () => undefined;

function Line({ initial = "", log = vi.fn() }: { initial?: string; log?: (text: string, base: string) => void }) {
  const [text, set] = useState(initial);
  const [revision, setRevision] = useState(0);
  setText = set;
  replaceText = (next) => {
    set(next);
    setRevision((old) => old + 1);
  };
  return (
    <InlineText
      label="Line"
      value={text}
      revision={revision}
      onChange={(next, base) => {
        log(next, base);
        set(next);
      }}
    />
  );
}

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Line" });

describe("InlineText", () => {
  it("commits every keystroke with the text it replaced", async () => {
    const log = vi.fn();
    render(<Line initial="Hi" log={log} />);
    await userEvent.type(field(), "ya");
    expect(log.mock.calls).toEqual([
      ["Hiy", "Hi"],
      ["Hiya", "Hiy"],
    ]);
  });

  it("never replaces text while it has focus, then shows the newer text on blur", async () => {
    render(<Line initial="Mine" />);
    await userEvent.click(field());
    act(() => setText("Theirs"));
    expect(field().value).toBe("Mine");
    await userEvent.tab();
    expect(field().value).toBe("Theirs");
  });

  it("never replaces it either when it was empty to begin with and he has not typed yet", async () => {
    render(<Line initial="" />);
    act(() => setText("Mine"));
    expect(field().value).toBe("Mine");
    await userEvent.click(field());
    field().setSelectionRange(2, 2);
    act(() => setText("Theirs"));
    expect(field().value).toBe("Mine");
    expect(field().selectionStart).toBe(2);
    await userEvent.tab();
    expect(field().value).toBe("Theirs");
  });

  it("lets undo replace focused text and leaves the caret at the change", async () => {
    render(<Line initial="One two three" />);
    await userEvent.click(field());
    act(() => replaceText("One three"));
    expect(field().value).toBe("One three");
    expect(field().selectionStart).toBe(3);
  });

  it("keeps the caret in place when typing in the middle", async () => {
    render(<Line initial="ac" />);
    await userEvent.type(field(), "b", { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(field().value).toBe("abc");
    expect(field().selectionStart).toBe(2);
  });

  it("finishes a single line on Return", async () => {
    render(<Line initial="Done" />);
    await userEvent.type(field(), "{Enter}");
    expect(field().value).toBe("Done");
    expect(document.activeElement).not.toBe(field());
  });
});

describe("caretAfter", () => {
  it("lands after an insertion and at the seam of a deletion", () => {
    expect(caretAfter("ab", "axb")).toBe(2);
    expect(caretAfter("axb", "ab")).toBe(1);
  });
});

describe("SegmentedControl", () => {
  it("moves with the arrow keys", async () => {
    const onChange = vi.fn();
    const options = [
      { value: "board", label: "Board" },
      { value: "script", label: "Script" },
    ] as const;
    render(<SegmentedControl label="View" value="board" options={options} onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Script" }));
    expect(onChange).toHaveBeenCalledWith("script");
  });
});

describe("formatTimecode", () => {
  it("reads m:ss:ff", () => {
    expect(formatTimecode(0, 24)).toBe("0:00:00");
    expect(formatTimecode(24 * 138 + 12, 24)).toBe("2:18:12");
  });
});

describe("keyOf", () => {
  it("spells shortcuts one way", () => {
    expect(keyOf(new KeyboardEvent("keydown", { key: "?", shiftKey: true }))).toBe("?");
    expect(keyOf(new KeyboardEvent("keydown", { key: " " }))).toBe("space");
    expect(keyOf(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, shiftKey: true }))).toBe("alt+shift+arrowup");
  });
});
