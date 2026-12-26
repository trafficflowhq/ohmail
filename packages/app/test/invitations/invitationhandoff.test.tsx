/** @vitest-environment jsdom */
/**
 * When the open invitation leaves the phone list (a refresh kept only the next one), the sheet moves to the
 * next waiting invitation once; a repeated refresh must not move it again, and a deliberate close stays closed.
 */
import type { ComponentProps } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { go, store } = vi.hoisted(() => ({
  go: vi.fn(),
  store: { toAnswer: [] as Array<Record<string, unknown>> },
}));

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
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({ PhoneInvitation: () => null }));
vi.mock("../../src/invitations/use-invitations.js", () => ({
  GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
  useInvitations: () => ({
    groups: {
      waiting: store.toAnswer.length,
      toAnswer: store.toAnswer,
      changed: [],
      unsupported: [],
      answered: [],
    },
    today: "2026-12-26",
    sources: { calendars: [{ id: "c", name: "c" }], tones: new Map() },
  }),
}));

const props = {
  route: { place: "week", sub: null, open: "A", stage: null, words: { panel: "invitations" } },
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

const rowOf = (event: string, day: string) => ({
  recordId: event,
  calendarId: "c",
  ref: { event, day, occurrence: null },
});

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  store.toAnswer = [];
});

describe("the next waiting invitation opens when the open one leaves", () => {
  it("moves to the waiting one once, and a repeat refresh does not move again", () => {
    store.toAnswer = [rowOf("A", "2026-12-25"), rowOf("B", "2026-12-26")];
    const view = render(<InvitationsPanel {...props} />);
    expect(go).not.toHaveBeenCalled();
    store.toAnswer = [rowOf("B", "2026-12-26")];
    view.rerender(<InvitationsPanel {...props} />);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(
      { place: "week", sub: "2026-12-26", open: "B", words: { panel: "invitations" } },
      { replace: true },
    );
    store.toAnswer = [rowOf("B", "2026-12-26")];
    view.rerender(<InvitationsPanel {...props} />);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("an open row, then a deliberate close, do not move the sheet", () => {
    store.toAnswer = [rowOf("A", "2026-12-25"), rowOf("B", "2026-12-26")];
    const view = render(<InvitationsPanel {...props} route={{ ...props.route, open: "B" }} />);
    expect(go).not.toHaveBeenCalled();
    view.rerender(<InvitationsPanel {...props} route={{ ...props.route, open: null }} />);
    expect(go).not.toHaveBeenCalled();
  });
});
