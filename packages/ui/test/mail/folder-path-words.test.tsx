/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListHead, type Way } from "../../src/mail/index.js";

const whole = "Folders / Work / 2026";

/* The same parts every time: the root said, the middle and the leaf leading somewhere. */
const parts: Way["parts"] = [
  { label: "Folders" },
  { label: "Work", onPress: () => {} },
  { label: "2026", onPress: () => {} },
];

/* A fresh way each render, so the head measures the line again. */
const wayTo = (more: Way["more"]): Way => ({ title: whole, more, parts });

/* The line is narrower than its parts while the middle one stands, and wider once it gives way. */
function narrow(line: HTMLElement): void {
  Object.defineProperty(line, "clientWidth", { configurable: true, value: 100 });
  Object.defineProperty(line, "scrollWidth", {
    configurable: true,
    get: () => {
      const shown = [...line.querySelectorAll<HTMLElement>("[data-part]")].filter((p) => !p.hidden).length;
      return shown === 3 ? 180 : 80;
    },
  });
}

afterEach(cleanup);

describe("ListHead, the way when the middle is given up", () => {
  it("says the whole way in words where the mark stands, instead of a button that does nothing", () => {
    const { container, rerender } = render(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);
    const mark = container.querySelector<HTMLElement>("[data-more]");
    expect(mark?.hidden).toBe(true);

    narrow(screen.getByRole("button", { name: "Work" }).parentElement as HTMLElement);
    rerender(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);

    const shown = container.querySelector<HTMLElement>("[data-more]");
    expect(shown?.hidden).toBe(false);
    expect(shown?.tagName).toBe("SPAN");
    expect(shown?.className).toBe("oh-control oh-listhead-step");
    expect(shown?.textContent).toBe("…");
    expect(shown?.getAttribute("role")).toBe("img");
    expect(shown?.getAttribute("aria-label")).toBe(whole);
    expect(shown?.tabIndex).toBe(-1);
    expect(screen.getByRole("img", { name: whole })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "…" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "2026" })).toHaveLength(1);
  });

  it("keeps the button, and only the button, where the mark opens the tree", () => {
    const onTree = vi.fn();
    const { container, rerender } = render(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);

    narrow(screen.getByRole("button", { name: "Work" }).parentElement as HTMLElement);
    rerender(<ListHead title="Taxes" way={wayTo({ label: "Tree", onPress: onTree })} />);

    fireEvent.click(screen.getByRole("button", { name: "Tree" }));
    expect(onTree).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("img", { name: whole })).toBeNull();
    expect(container.querySelector("[data-more]")?.tagName).toBe("BUTTON");
  });
});
