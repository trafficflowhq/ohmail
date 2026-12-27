/** @vitest-environment jsdom */
/**
 * The group above the actions on the open found card is named after the actions it holds: with no destination the
 * group holds only Dismiss and says "dismiss"; with one it holds Add and Dismiss and says "add".
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { FromMailReading } from "../../src/frommail/FromMailReading.js";

const h = vi.hoisted(() => ({
  target: null as { id: string; name: string } | null,
  dismiss: vi.fn(),
  add: vi.fn(),
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: {} }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({
    rows: [{ id: "a", alreadyOn: null, sourceWords: null }],
    today: "2026-12-27",
    target: h.target,
    toneOf: () => null,
    onCalendar: () => null,
  }),
  useAdd: () => ({ busy: false, add: h.add }),
  useDismissFound: () => h.dismiss,
}));
vi.mock("../../src/calendar/use-event-placement.js", () => ({ useEventPlacement: () => null }));
vi.mock("../../src/calendar/use-place-suggestions.js", () => ({ useMaps: () => null }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useCalendarLetter: () => null }));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "" }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
}));
vi.mock("@ohmail/ui/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/ui/calendar")>();
  return {
    ...real,
    EventCard: ({ answers }: { answers?: ReactNode }) => <div data-testid="answers">{answers}</div>,
    EventBridge: () => null,
  };
});
vi.mock("@ohmail/ui/mail", () => ({
  ActionPanel: () => null,
  BlankColumn: () => null,
  Sheet: () => null,
}));

const props = {
  route: { place: "frommail", open: "a" },
  plan: { device: "phone" },
} as unknown as ComponentProps<typeof FromMailReading>;

afterEach(cleanup);

describe("the group name on the open found card", () => {
  it("is the name of the only action when there is no destination", () => {
    h.target = null;
    render(<FromMailReading {...props} />);
    const group = screen.getByRole("group", { name: "dismiss" });
    expect(group.querySelectorAll("button")).toHaveLength(1);
    expect(group.textContent).toBe("dismiss");
    expect(screen.queryByRole("group", { name: "add" })).toBeNull();
  });

  it("keeps saying add and holds both buttons in order when there is a destination", () => {
    h.target = { id: "desk", name: "Desk" };
    render(<FromMailReading {...props} />);
    const group = screen.getByRole("group", { name: "add" });
    const labels = [...group.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toEqual(["add", "dismiss"]);
  });
});
