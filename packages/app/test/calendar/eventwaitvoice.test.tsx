/** @vitest-environment jsdom */
/**
 * THE WAIT IS HEARD: while the mail-patterns calendar list is still reading, a person
 * browsing it is told the wait continues, not left with an unseen shape alone.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarList, CalendarPatterns } from "../../src/calendar/patterns.js";

const world = vi.hoisted(() => {
  const engine = {
    subscribe: () => () => undefined,
    calendarRead: () => world.outcome,
    readCalendar: vi.fn(),
  };
  return {
    online: false,
    outcome: undefined as { kind: string; word?: string } | undefined,
    engine,
  };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: world.engine, session: {} }, route: {} }),
  useNotice: () => undefined,
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/app-logic/engine", () => ({
  useEngineOrNull: () => null,
  useSyncStatus: () => ({ failures: 0 }),
}));
vi.mock("@ohmail/app-logic/session/browser-online", () => ({
  useBrowserOnline: () => world.online,
}));
vi.mock("@ohmail/app-logic/session/loading-grace", () => ({
  useLoadingGrace: (flag: boolean) => flag,
}));

beforeEach(() => {
  world.online = true;
  world.outcome = { kind: "pending" };
  world.engine.readCalendar.mockClear();
});
afterEach(() => cleanup());

describe("the calendar list's wait for events", () => {
  it("names the wait while the list is still reading", () => {
    render(
      <CalendarPatterns pending>
        <CalendarList />
      </CalendarPatterns>,
    );
    const bar = screen.getByRole("progressbar", { name: "loading" });
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(document.querySelector(".oh-rowsshape")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("falls silent once a row is known", () => {
    const { rerender } = render(
      <CalendarPatterns pending>
        <CalendarList />
      </CalendarPatterns>,
    );
    rerender(
      <CalendarPatterns pending>
        <CalendarList count={1}>Review</CalendarList>
      </CalendarPatterns>,
    );
    expect(screen.getByText("Review")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
