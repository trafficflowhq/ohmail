/**
 * When the side agenda's first day changes to a new week, the list starts at its top; at the same first
 * day, a refresh keeps the reader's place.
 */
/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAgendaScroll } from "../../src/agenda/use-agenda-scroll.js";

afterEach(cleanup);

describe("the side agenda's landing after paging forward", () => {
  it("starts at the top when the first day moves to a new week", () => {
    const scroller = { current: document.createElement("div") };
    const openRow = { current: null };
    const { rerender } = renderHook(
      ({ day }: { day: string }) => useAgendaScroll(day, false, openRow, scroller, null, day),
      { initialProps: { day: "2026-11-02" } },
    );
    scroller.current.scrollTop = 700;
    rerender({ day: "2026-11-09" });
    expect(scroller.current.scrollTop).toBe(0);
  });

  it("keeps the reader's place at the same first day", () => {
    const scroller = { current: document.createElement("div") };
    const openRow = { current: null };
    const { rerender } = renderHook(
      ({ day }: { day: string }) => useAgendaScroll(day, false, openRow, scroller, null, day),
      { initialProps: { day: "2026-11-02" } },
    );
    rerender({ day: "2026-11-09" });
    scroller.current.scrollTop = 300;
    rerender({ day: "2026-11-09" });
    expect(scroller.current.scrollTop).toBe(300);
  });
});
