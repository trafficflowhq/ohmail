/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListHead, type Way } from "../../src/mail/index.js";

const whole = "Folders / Work / 2026 / Taxes";

/* A fresh way each render, so the head measures the line again; the work part opens or stands as text. */
const wayTo = (opens: boolean, yearOpens = true): Way => ({
  title: whole,
  more: { label: "…" },
  parts: [
    { label: "Folders" },
    opens ? { label: "Work", onPress: () => {} } : { label: "Work" },
    yearOpens ? { label: "2026", onPress: () => {} } : { label: "2026" },
  ],
});

afterEach(cleanup);

describe("ListHead, the focus kept when a parent of the way stops opening", () => {
  it("moves the focus from the work button to the next opening part", () => {
    const openWork = vi.fn();
    const openYear = vi.fn();
    const way = (opens: boolean): Way => ({
      title: whole,
      more: { label: "…" },
      parts: [
        { label: "Folders" },
        opens ? { label: "Work", onPress: openWork } : { label: "Work" },
        { label: "2026", onPress: openYear },
      ],
    });
    const { rerender } = render(<ListHead title="Taxes" way={way(true)} />);
    screen.getByRole("button", { name: "Work" }).focus();
    rerender(<ListHead title="Taxes" way={way(false)} />);

    expect(screen.getByRole("button", { name: "2026" })).toBe(document.activeElement);
    expect(openWork).not.toHaveBeenCalled();
    expect(openYear).not.toHaveBeenCalled();
  });

  it("lands the focus on the way's line when no part opens any more", () => {
    const { container, rerender } = render(<ListHead title="Taxes" way={wayTo(true, false)} />);
    screen.getByRole("button", { name: "Work" }).focus();
    rerender(<ListHead title="Taxes" way={wayTo(false, false)} />);

    expect(container.querySelector(".oh-listhead-way")).toBe(document.activeElement);
  });

  it("leaves the focus where the person moved it, on a control outside the way", () => {
    const { rerender } = render(
      <>
        <button type="button">Elsewhere</button>
        <ListHead title="Taxes" way={wayTo(true)} />
      </>,
    );
    screen.getByRole("button", { name: "Work" }).focus();
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    rerender(
      <>
        <button type="button">Elsewhere</button>
        <ListHead title="Taxes" way={wayTo(false)} />
      </>,
    );

    expect(screen.getByRole("button", { name: "Elsewhere" })).toBe(document.activeElement);
  });
});
