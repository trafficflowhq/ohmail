/** @vitest-environment jsdom */
/**
 * The agenda's month begins at the head of its grid: on a phone plan the occurrence span reaches into the week
 * before the anchor's first of month, even when the web host draws desktop chrome. A desktop plan keeps the span
 * at its own days.
 */
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { readerZones } from "@ohmail/app-logic/calendar";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { expect, it } from "vitest";
import { useWhere } from "../../src/calendar/where.js";

type WhereArgs = Parameters<typeof useWhere>;

const frameFor = (device: "desktop" | "phone") =>
  ({
    api: {
      host: { device: { build: { surface: "web" } } },
      plan: { device },
    },
  }) as unknown as FrameInner;

const run = (device: "desktop" | "phone") => {
  const args = [
    {},
    { place: "agenda", sub: "2026-12-20", words: {} },
    { weekStart: 0 },
    "UTC",
    readerZones(),
  ] as unknown as WhereArgs;
  const wrap = ({ children }: { children: ReactNode }) => (
    <FrameContext.Provider value={frameFor(device)}>{children}</FrameContext.Provider>
  );
  const { result, unmount } = renderHook(() => useWhere(...args), { wrapper: wrap });
  const where = result.current;
  unmount();
  return where;
};

it("a phone plan on a web host reaches into the week before the anchor's month", () => {
  const where = run("phone");
  expect(where).not.toBeNull();
  expect(where?.span.first).toBe("2026-11-30");
  expect(where?.span.last).toBe("2027-02-17");
  expect(where?.agenda.first).toBe("2026-12-20");
});

it("a desktop plan on the same web host keeps the span at the anchor", () => {
  const where = run("desktop");
  expect(where).not.toBeNull();
  expect(where?.span.first).toBe("2026-12-20");
  expect(where?.agenda.first).toBe("2026-12-20");
});
