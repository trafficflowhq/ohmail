/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
function narrow(line: HTMLElement, width: number): void {
  Object.defineProperty(line, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(line, "scrollWidth", {
    configurable: true,
    get: () => {
      const shown = [...line.querySelectorAll<HTMLElement>("[data-part]")].filter((p) => !p.hidden).length;
      return shown === 3 ? 180 : 80;
    },
  });
}

const shownText = (line: HTMLElement): string[] =>
  [...line.children].filter((el) => !el.hidden).map((el) => el.textContent ?? "");

afterEach(cleanup);

describe("ListHead, the way read in the order shown", () => {
  it("reads Folders, the mark, then the leaf left, with the whole way as an image", () => {
    const { container, rerender } = render(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);
    const line = container.querySelector<HTMLElement>(".oh-listhead-way") as HTMLElement;
    narrow(line, 100);
    rerender(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);

    expect(shownText(line)).toEqual(["Folders", "…", "2026"]);
    expect(screen.getByRole("img", { name: whole })).toBeTruthy();
  });

  it("reads every part in order when the line is wide enough", () => {
    const { container, rerender } = render(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);
    const line = container.querySelector<HTMLElement>(".oh-listhead-way") as HTMLElement;
    narrow(line, 200);
    rerender(<ListHead title="Taxes" way={wayTo({ label: "…" })} />);

    expect(shownText(line)).toEqual(["Folders", "Work", "2026"]);
    expect(screen.queryByRole("img", { name: whole })).toBeNull();
  });
});
