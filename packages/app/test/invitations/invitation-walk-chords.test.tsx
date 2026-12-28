/** @vitest-environment jsdom */
/**
 * The walk chords: unshifted J and K step the rows whichever case the keyboard is in, and a shifted
 * arrow is left alone — the registry's rule is that a bare binding does not claim its shifted twin.
 */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { go } = vi.hoisted(() => ({ go: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go } }),
  useReport: () => () => undefined,
  useSelectionBar: () => undefined,
}));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));
vi.mock("../../src/frame/product.js", () => ({ eventRefString: (ref: { event: string }) => ref.event }));
vi.mock("../../src/calendar/patterns.js", () => ({ CalendarList: () => null }));
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({ PhoneInvitation: () => null }));
type ItemStubProps = { row: { ref: { event: string } }; open: boolean; onOpen: () => void };
vi.mock("../../src/invitations/InvitationItem.js", async () => {
  const { AgendaRow } = await import("@ohmail/ui/calendar");
  return {
    InvitationItem: ({ row, open, onOpen }: ItemStubProps) => (
      <AgendaRow mark={{ kind: "outlined" }} title={row.ref.event} time="" open={open} onOpen={onOpen} />
    ),
  };
});
vi.mock("../../src/invitations/use-invitations.js", () => {
  const rows = [
    { recordId: "a", ref: { event: "first", day: "2026-12-25", occurrence: null } },
    { recordId: "b", ref: { event: "second", day: "2026-12-25", occurrence: null } },
    { recordId: "c", ref: { event: "third", day: "2026-12-25", occurrence: null } },
  ];
  return {
    GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
    useInvitations: () => ({
      groups: { waiting: 3, toAnswer: rows, changed: [], unsupported: [], answered: [] },
      today: "2026-12-25",
      sources: { calendars: [], tones: new Map() },
    }),
  };
});

const plan = {
  size: "compact",
  short: false,
  pointer: "fine",
  device: "desktop",
  pose: null,
  rail: "dock",
  columns: 1,
  handles: false,
};

function withOpen(open: string | null) {
  return {
    route: { place: "week", sub: null, open, stage: null, words: {} },
    plan,
    keysHere: true,
    onClose: vi.fn(),
  } as unknown as ComponentProps<typeof InvitationsPanel>;
}

const rowOf = (name: string) => screen.getByRole("button", { name });

afterEach(cleanup);
beforeEach(() => go.mockClear());

describe("the walk chords", () => {
  it.each([
    { key: "J", shiftKey: false, handled: false, lands: "third" },
    { key: "K", shiftKey: false, handled: false, lands: "first" },
    { key: "ArrowDown", shiftKey: true, handled: true, lands: null },
    { key: "j", shiftKey: false, handled: false, lands: "third" },
    { key: "ArrowUp", shiftKey: true, handled: true, lands: null },
  ])("$key with shift $shiftKey from the second row", ({ key, shiftKey, handled, lands }) => {
    render(<InvitationsPanel {...withOpen(null)} />);
    const row = rowOf("second");
    row.focus();
    expect(fireEvent.keyDown(row, { key, shiftKey })).toBe(handled);
    if (lands === null) {
      expect(go).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(row);
      return;
    }
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(expect.objectContaining({ open: lands }));
    expect(document.activeElement).toBe(rowOf(lands));
  });
});
