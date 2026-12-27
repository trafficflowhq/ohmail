/** @vitest-environment jsdom */
/**
 * THE SLASH SEARCH KEEPS THE CHOSEN DAY: entering search with the slash keeps the day of the place it came from,
 * so switching back to Day lands on that day and not on today.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { CalendarKeys } from "../../src/calendar/CalendarKeys.js";

const world = vi.hoisted(
  (): {
    bindings: readonly KeyBinding[];
    go: ReturnType<typeof vi.fn>;
    route: Record<string, unknown>;
  } => ({ bindings: [], go: vi.fn(), route: {} }),
);

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...real,
    useKeyBindings: (bindings: readonly KeyBinding[]) => {
      world.bindings = bindings;
    },
  };
});
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    commands: { go: world.go },
    route: world.route,
    host: { wires: { calendar: {} } },
  }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));
vi.mock("../../src/calendar/check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/check.js")>()),
  useCalendarCheck: () => null,
}));
vi.mock("../../src/calendar/use-new-event.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/use-new-event.js")>()),
  useNewEvent: () => null,
}));

function mount(sub: string | null): void {
  world.route = { place: "month", sub, open: null, stage: null, words: {} };
  render(<CalendarKeys />);
}

function press(chord: string): void {
  const binding = world.bindings.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run();
}

afterEach(() => {
  cleanup();
  world.bindings = [];
  world.go.mockClear();
});

describe("the slash search keeps the chosen day", () => {
  it("from the dated month of the fifteenth of May 2027 the target carries that day", () => {
    mount("2027-05-15");
    press("/");
    expect(world.go.mock.calls).toEqual([[{ place: "calsearch", sub: "2027-05-15" }]]);
  });

  it("without a day the target has no date of its own", () => {
    mount(null);
    press("/");
    expect(world.go).toHaveBeenCalledTimes(1);
    const target = world.go.mock.calls[0][0] as { place: string; sub?: string | null };
    expect(target.place).toBe("calsearch");
    expect(target.sub ?? null).toBeNull();
  });
});
