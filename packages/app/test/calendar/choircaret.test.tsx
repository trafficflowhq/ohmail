/** @vitest-environment jsdom */
/**
 * THE SLASH FROM THE SEARCH RESULTS RETURNS TO THE FIELD: with results on the dated search and nothing open,
 * the slash focuses the search field with its words selected and starts no navigation; every other state
 * still navigates to search.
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
vi.mock("../../src/frame/FrameRoot.js", () => ({
  useFrameElement: () => ({ current: document.getElementById("frame-root") }),
}));

let button: HTMLButtonElement;

function mount(route: Record<string, unknown>): void {
  document.body.innerHTML =
    '<div id="frame-root"><input type="search" class="cal-sr-input" value="choir" /><button>result</button></div>';
  button = document.querySelector("button")!;
  world.route = route;
  render(<CalendarKeys />);
}

function slash(): void {
  const binding = world.bindings.find((b) => b.chord === "/");
  expect(binding).toBeDefined();
  binding?.run();
}

afterEach(() => {
  cleanup();
  world.bindings = [];
  world.go.mockClear();
  document.body.innerHTML = "";
});

describe("the slash from the search results returns to the field", () => {
  it("with dated results and no open card it focuses the field, selects the words, and goes nowhere", () => {
    mount({ place: "calsearch", sub: "2026-12-28", open: null, stage: null, words: { q: "choir" } });
    button.focus();
    slash();
    expect(world.go).toHaveBeenCalledTimes(0);
    const input = document.querySelector<HTMLInputElement>("input.cal-sr-input")!;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
    expect(input.value).toBe("choir");
  });

  it("from the month with empty words it still navigates to search with the day kept", () => {
    mount({ place: "month", sub: "2026-12-28", open: null, stage: null, words: {} });
    slash();
    expect(world.go).toHaveBeenCalledTimes(1);
    expect(world.go.mock.calls[0][0]).toEqual({ place: "calsearch", sub: "2026-12-28" });
  });
});
