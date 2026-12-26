/** @vitest-environment jsdom */
/**
 * On the phone invitation sheet the keys keep to what the sheet's own buttons show: with one answered invitation,
 * nothing open, a backwards step goes nowhere, and past the last one a forwards step stays put.
 */
import type { ComponentProps, KeyboardEventHandler } from "react";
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
vi.mock("../../src/frame/product.js", () => ({
  eventRefString: (ref: { event: string }) => ref.event,
}));
vi.mock("../../src/calendar/patterns.js", () => ({ CalendarList: () => null }));
vi.mock("../../src/invitations/InvitationItem.js", () => ({ InvitationItem: () => null }));
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({
  PhoneInvitation: ({ onKeys }: { onKeys: KeyboardEventHandler<HTMLDivElement> }) => (
    <div data-testid="sheet" onKeyDown={onKeys} />
  ),
}));
vi.mock("../../src/invitations/use-invitations.js", () => ({
  GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
  useInvitations: () => ({
    groups: {
      waiting: 0,
      toAnswer: [],
      changed: [],
      unsupported: [],
      answered: [{ recordId: "A", ref: { event: "A", day: "2026-12-25", occurrence: null } }],
    },
    today: "2026-12-25",
    sources: { calendars: [], tones: new Map() },
  }),
}));

const props = {
  route: { place: "week", sub: null, open: null, stage: null, words: {} },
  plan: {
    size: "compact",
    short: false,
    pointer: "coarse",
    device: "phone",
    pose: null,
    rail: "dock",
    columns: 1,
    handles: false,
  },
  keysHere: true,
  onClose: vi.fn(),
} as unknown as ComponentProps<typeof InvitationsPanel>;

const sheet = () => screen.getByTestId("sheet");

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
});

describe("the phone sheet's keys and its one answered invitation", () => {
  it("with nothing open, k and ArrowUp go nowhere", () => {
    render(<InvitationsPanel {...props} />);
    fireEvent.keyDown(sheet(), { key: "k" });
    fireEvent.keyDown(sheet(), { key: "ArrowUp" });
    expect(go).not.toHaveBeenCalled();
  });

  it("j opens the answer once, and past the last one ArrowDown stays put", () => {
    const view = render(<InvitationsPanel {...props} />);
    fireEvent.keyDown(sheet(), { key: "j" });
    expect(go).toHaveBeenCalledTimes(1);
    go.mockClear();
    view.rerender(<InvitationsPanel {...props} route={{ ...props.route, open: "A" }} />);
    fireEvent.keyDown(sheet(), { key: "ArrowDown" });
    expect(go).not.toHaveBeenCalled();
  });
});
