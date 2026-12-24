import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fly, useSortable } from "./index";
import { plan, reorder, targetIndex } from "./sortable-layout";
import { cssSprings } from "./springs";

const row = (top: number, height: number) => ({ left: 0, top, width: 100, height });

describe("springs", () => {
  it("publishes each spring as a CSS easing", () => {
    for (const { css, duration } of Object.values(cssSprings)) {
      expect(css).toMatch(/^\d+ms linear\(/);
      expect(duration).toBeGreaterThan(0);
    }
  });
});

describe("a flight", () => {
  it("plays when only the height changed", () => {
    const element = document.createElement("div");
    element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200);
    const animate = vi.fn(() => ({ finished: new Promise(() => undefined), cancel: () => undefined }));
    Object.assign(element, { animate });
    fly(element, { left: 0, top: 0, width: 100, height: 50 }, { scale: true });
    expect(animate).toHaveBeenCalledTimes(1);
    fly(element, { left: 0, top: 0, width: 100, height: 200 }, { scale: true });
    expect(animate).toHaveBeenCalledTimes(1);
  });
});

describe("sortable layout", () => {
  const mixed = [row(0, 40), row(50, 80), row(140, 40)];

  it("moves neighbors by the dragged card's size when sizes differ", () => {
    expect(plan(mixed, [0], 2, "y").map(({ y }) => y)).toEqual([140, -50, -50]);
  });

  it("makes room once the card passes a neighbor's middle, in both directions", () => {
    expect(targetIndex(mixed, 0, { x: 0, y: 40 }, "y")).toBe(0);
    expect(targetIndex(mixed, 0, { x: 0, y: 60 }, "y")).toBe(1);
    expect(targetIndex(mixed, 2, { x: 0, y: -60 }, "y")).toBe(1);
  });

  it("wraps across rows in a grid", () => {
    const grid = [0, 1, 2, 3].map((n) => ({ left: (n % 2) * 110, top: Math.floor(n / 2) * 90, width: 100, height: 80 }));
    expect(targetIndex(grid, 0, { x: 100, y: 80 }, "grid")).toBe(3);
    expect(plan(grid, [0], 3, "grid")[2]).toEqual({ x: 110, y: -90 });
  });
});

describe("several cards in one hand", () => {
  const grid = Array.from({ length: 6 }, (_, n) => ({ left: n * 110, top: 0, width: 100, height: 80 }));

  it("lands them side by side, and counts only the cards that stay", () => {
    expect(reorder(["a", "b", "c", "d", "e"], ["a", "d"], 2)).toEqual(["b", "c", "a", "d", "e"]);
    expect(targetIndex(grid, 0, { x: 550, y: 0 }, "grid", [0, 2])).toBe(4);
    const shifts = plan(grid, [0, 2], 4, "grid").map(({ x }) => x);
    expect(shifts).toEqual([440, -110, 330, -220, -220, -220]);
  });
});

function List({ onMove }: { onMove: (id: string, to: number) => void }) {
  const [ids, setIds] = useState(["a", "b", "c"]);
  const sortable = useSortable({
    ids,
    axis: "y",
    name: (id) => `Scene ${id}`,
    onMove: (id, to) => {
      onMove(id, to);
      setIds((old) => old.filter((each) => each !== id).toSpliced(to, 0, id));
    },
  });
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} data-testid={id} {...sortable.item(id)}>
          <input aria-label={`Line ${id}`} />
        </li>
      ))}
    </ul>
  );
}

const order = () => screen.getAllByRole("listitem").map((item) => item.dataset.testid);

function layOut() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function measure(this: HTMLElement) {
    const index = [...(this.parentElement?.children ?? [])].indexOf(this);
    return new DOMRect(0, index * 50, 100, 40);
  });
}

describe("useSortable", () => {
  it("reorders from the keyboard and says where the card went", () => {
    render(<List onMove={vi.fn()} />);
    fireEvent.keyDown(screen.getByTestId("a"), { key: "ArrowDown", altKey: true });
    expect(order()).toEqual(["b", "a", "c"]);
    expect(document.activeElement).toBe(screen.getByTestId("a"));
    expect(screen.getByRole("status").textContent).toBe("Scene a, 2 of 3");
  });

  it("reorders by dragging, and Escape puts it back", async () => {
    layOut();
    const onMove = vi.fn();
    render(<List onMove={onMove} />);
    const drag = async (end: () => void) => {
      const card = screen.getByTestId("a");
      fireEvent.pointerDown(card, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 20 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 110 });
      await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      end();
    };
    await drag(() => fireEvent.keyDown(window, { key: "Escape" }));
    expect(onMove).not.toHaveBeenCalled();
    await drag(() => fireEvent.pointerUp(window, { pointerId: 1 }));
    expect(onMove).toHaveBeenCalledExactlyOnceWith("a", 2);
    expect(order()).toEqual(["b", "c", "a"]);
    vi.restoreAllMocks();
  });

  it("leaves text fields alone", async () => {
    const onMove = vi.fn();
    render(<List onMove={onMove} />);
    fireEvent.pointerDown(screen.getByLabelText("Line a"), { button: 0, pointerId: 1, pointerType: "mouse" });
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 90 });
    await act(() => new Promise((done) => setTimeout(done, 40)));
    expect(document.documentElement.dataset.dragging).toBeUndefined();
  });
});
