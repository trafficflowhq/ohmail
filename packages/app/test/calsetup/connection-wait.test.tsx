/** @vitest-environment jsdom */
/**
 * Each connection waits its own wait: after one connection's slow note, switching to another pending connection
 * shows the reading again with no note and no offer, and only that connection's own eight seconds bring them back.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarsStep } from "../../src/calsetup/AfterSteps.js";
import { SLOW_AFTER_MS } from "../../src/calsetup/slow-wait.js";
import { setupPort } from "./world.js";

vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => Object.assign((key: string) => key, { rich: () => null }),
}));

type CalendarsProps = Parameters<typeof CalendarsStep>[0];

const propsFor = (connection: string): CalendarsProps =>
  ({
    mirror: { calendars: [], connections: [], tones: new Map(), eventsOn: () => 0 },
    connection,
    port: setupPort(async () => ["caldav"]),
    way: null,
    close: null,
    again: vi.fn(),
    renewing: undefined,
    next: vi.fn(),
    keepGoing: vi.fn(),
    out: vi.fn(),
  }) as unknown as CalendarsProps;

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("each connection waits its own wait", () => {
  it("a second pending connection shows no note and no offer until its own wait", () => {
    const first = propsFor("one");
    const view = render(<CalendarsStep {...first} />);
    act(() => {
      vi.advanceTimersByTime(SLOW_AFTER_MS);
    });
    expect(screen.getByRole("button", { name: "calendars.keepGoing" })).toBeDefined();
    expect(screen.getByText("calendars.slow")).toBeDefined();

    view.rerender(<CalendarsStep {...propsFor("two")} />);
    expect(screen.queryByText("calendars.slow")).toBeNull();
    expect(screen.queryByRole("button", { name: "calendars.keepGoing" })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SLOW_AFTER_MS - 1);
    });
    expect(screen.queryByText("calendars.slow")).toBeNull();
    expect(screen.queryByRole("button", { name: "calendars.keepGoing" })).toBeNull();
    expect(first.keepGoing).not.toHaveBeenCalled();
    expect(first.out).not.toHaveBeenCalled();
  });

  it("a fresh mirror on the same connection keeps its running wait", () => {
    const second = propsFor("two");
    const view = render(<CalendarsStep {...second} />);
    act(() => {
      vi.advanceTimersByTime(SLOW_AFTER_MS - 1);
    });
    expect(screen.queryByRole("button", { name: "calendars.keepGoing" })).toBeNull();
    // A mirror refresh of the same content must not restart or reset the wait.
    view.rerender(<CalendarsStep {...propsFor("two")} />);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("button", { name: "calendars.keepGoing" })).toBeDefined();
    expect(screen.getByText("calendars.slow")).toBeDefined();
    expect(second.keepGoing).not.toHaveBeenCalled();
    expect(second.out).not.toHaveBeenCalled();
  });
});
