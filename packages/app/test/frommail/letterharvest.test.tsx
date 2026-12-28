/** @vitest-environment jsdom */
/** With nothing found yet the reading column waits for mail before it says there is nothing to add. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { FromMailReading } from "../../src/frommail/FromMailReading.js";

const flags = vi.hoisted(() => ({
  copyPending: false,
  replacing: false,
  bootstrapping: false,
  failures: 0,
  terminal: false,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: {} }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({
    rows: [],
    today: "2026-12-28",
    target: null,
    toneOf: () => null,
    onCalendar: () => null,
  }),
  useAdd: () => ({}),
  useDismissFound: () => () => undefined,
}));
vi.mock("../../src/calendar/use-event-placement.js", () => ({ useEventPlacement: () => null }));
vi.mock("../../src/calendar/use-place-suggestions.js", () => ({ useMaps: () => null }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useCalendarLetter: () => null }));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "" }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string, args?: { count: number }) =>
    word === "waiting" ? `waiting ${args?.count}` : word,
}));
vi.mock("@ohmail/ui/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/mail")>()),
  ActionPanel: () => null,
  Sheet: () => null,
}));
vi.mock("@ohmail/app-logic/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/engine")>()),
  useLocalCopyPending: () => flags.copyPending,
  useMirrorReplacing: () => flags.replacing,
  useSyncStatus: () => ({
    bootstrapping: flags.bootstrapping,
    failures: flags.failures,
    terminal: flags.terminal,
  }),
}));

const props = {
  route: { place: "frommail", open: null },
  plan: { device: "desktop", rail: "side" },
} as unknown as ComponentProps<typeof FromMailReading>;

const columnText = () => document.querySelector("[data-blank-column]")?.textContent;

beforeEach(() => {
  flags.copyPending = flags.replacing = flags.bootstrapping = false;
  flags.failures = 0;
  flags.terminal = false;
});
afterEach(cleanup);

describe("the reading column with nothing found yet", () => {
  it("says loading while a local copy, a mirror swap or a first sync still runs", () => {
    flags.copyPending = true;
    const view = render(<FromMailReading {...props} />);
    expect(columnText()).toBe("loading");
    flags.copyPending = false;
    flags.replacing = true;
    view.rerender(<FromMailReading {...props} />);
    expect(columnText()).toBe("loading");
    flags.replacing = false;
    flags.bootstrapping = true;
    view.rerender(<FromMailReading {...props} />);
    expect(columnText()).toBe("loading");
  });

  it("says waiting with no letters once nothing is loading, sync failures included", () => {
    flags.bootstrapping = true;
    flags.failures = 1;
    const view = render(<FromMailReading {...props} />);
    expect(columnText()).toBe("waiting 0");
    flags.bootstrapping = false;
    view.rerender(<FromMailReading {...props} />);
    expect(columnText()).toBe("waiting 0");
  });
});
