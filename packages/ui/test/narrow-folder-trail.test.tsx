/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListHead, type Way } from "../src/mail/Lists/ListHead.js";

/* The root said, Work pressing, and the leaf pressing only when the case asks. */
function makeWay(leafPresses: boolean): { way: Way; onWork: () => void; onTrips: () => void } {
  const onWork = vi.fn();
  const onTrips = vi.fn();
  const way: Way = {
    title: "Folders / Work / Trips / March",
    parts: [
      { label: "Folders" },
      { label: "Work", onPress: onWork },
      leafPresses ? { label: "Trips", onPress: onTrips } : { label: "Trips" },
    ],
    more: { label: "…" },
  };
  return { way, onWork, onTrips };
}

/* The room the line has, and the width its parts take while Work still stands on it. */
function widths(line: HTMLElement, room: number, full: number): void {
  Object.defineProperty(line, "clientWidth", { configurable: true, value: room });
  Object.defineProperty(line, "scrollWidth", {
    configurable: true,
    get: () => {
      const work = [...line.querySelectorAll<HTMLElement>("[data-part]")][1];
      return work && !work.hidden ? full : room - 10;
    },
  });
}

function head(way: Way) {
  return <ListHead title="March" way={way} />;
}

afterEach(cleanup);

describe("ListHead, the way when the column narrows", () => {
  it("moves the focus to the next press when the part under it gives way", () => {
    const { way, onWork, onTrips } = makeWay(true);
    const { container, rerender } = render(head(way));
    const line = container.querySelector<HTMLElement>(".oh-listhead-way") as HTMLElement;
    widths(line, 180, 250);
    const work = screen.getByRole("button", { name: "Work" });
    work.focus();
    rerender(head({ ...way }));
    expect(work.hidden).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Trips" }));
    expect(onWork).not.toHaveBeenCalled();
    expect(onTrips).not.toHaveBeenCalled();
  });

  it("lets the line itself hold the focus when no press survives it", () => {
    const { way } = makeWay(false);
    const { container, rerender } = render(head(way));
    const line = container.querySelector<HTMLElement>(".oh-listhead-way") as HTMLElement;
    widths(line, 180, 250);
    screen.getByRole("button", { name: "Work" }).focus();
    rerender(head({ ...way }));
    expect(line.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(line);
  });

  it("keeps the focus where it stands on a rerender that fits", () => {
    const { way } = makeWay(false);
    const { container, rerender } = render(head(way));
    const line = container.querySelector<HTMLElement>(".oh-listhead-way") as HTMLElement;
    widths(line, 300, 250);
    const work = screen.getByRole("button", { name: "Work" });
    work.focus();
    rerender(head({ ...way }));
    expect(work.hidden).toBe(false);
    expect(document.activeElement).toBe(work);
  });
});
