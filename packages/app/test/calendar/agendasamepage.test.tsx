/** @vitest-environment jsdom */
/** The side agenda draws through the same letters, so an unchanged rerender keeps one array for AgendaView's memo. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarBody } from "../../src/calendar/CalendarBody.js";

const store = vi.hoisted(() => ({
  faces: [] as { id: string; state: string; letter?: { cancelled: boolean; text: string } }[],
  drawn: vi.fn((props: { input: { events: { id: string }[] } }) => null),
}));

vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => false, CalendarList: () => null }));
vi.mock("../../src/invitations/EventAnswers.js", () => ({ useInvitationAnswer: () => ({}) }));
vi.mock("../../src/calendar/use-agenda-panel.js", () => ({ useAgendaPanel: () => ({ visible: true }) }));
vi.mock("../../src/calendar/use-event-browse.js", () => ({ useEventBrowse: () => undefined }));
vi.mock("../../src/calendar/use-grid-keys.js", () => ({ useGridKeys: () => undefined }));
vi.mock("../../src/calendar/CalendarCurrentView.js", () => ({ CurrentView: () => null }));
vi.mock("../../src/calendar/CalendarFrameHead.js", () => ({ CalendarFrameHead: () => null }));
vi.mock("../../src/calendar/compact-invitation.js", () => ({ useCompactInvitation: () => undefined }));
vi.mock("../../src/calendar/CalendarPanels.js", () => ({ CalendarPanels: store.drawn }));
vi.mock("../../src/calendar/NewEvent.js", () => ({ NewEvent: () => null }));
vi.mock("../../src/calendar/OpenEvent.js", () => ({ OpenEvent: () => null }));
vi.mock("../../src/calendar/EventActionQuestion.js", () => ({ EventActionQuestion: () => null }));
vi.mock("../../src/calendar/RecoveredProposals.js", () => ({ RecoveredProposals: () => null }));
vi.mock("../../src/calendar/use-event-proposals.js", () => ({ ProposalQuestion: () => null }));
vi.mock("../../src/calendar/open-face.js", () => ({ openFace: () => undefined }));
vi.mock("../../src/calendar/use-today-pulse.js", () => ({ useTodayPulse: () => undefined }));
vi.mock("../../src/calendar/event-menu-trigger.js", () => ({ SlotMenu: () => null }));
vi.mock("../../src/calendar/CalendarMenus.js", () => ({
  CalendarMenus: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../src/calendar/connection-notice.js", () => ({ useCalendarConnectionNotice: () => undefined }));
vi.mock("../../src/calendar/use-new-event.js", () => ({
  useNewEvent: () => vi.fn(),
  useNewEventKey: () => undefined,
}));
vi.mock("../../src/calendar/use-calendar-canvas.js", () => ({
  useCalendarCanvas: () => ({ menu: {}, actions: { proposal: {} }, input: {}, edge: {} }),
}));
vi.mock("../../src/month/MonthRunScope.js", () => ({ useMonthViewport: () => null }));
vi.mock("../../src/week/index.js", () => ({ weekLayout: () => ({ one: false }) }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useSharedCalendarSettings: () => undefined }));
vi.mock("../../src/calendar/CalendarFirstStep.js", () => ({
  CalendarFirstStep: () => null,
  CalendarLanding: () => null,
  useCalendarFirstStep: () => false,
  useCalendarLoading: () => false,
}));
vi.mock("../../src/calendar/where.js", () => ({
  shifted: () => null,
  useFaces: () => ({ events: store.faces, edge: {} }),
  useSettings: () => ({}),
  useSources: () => ({}),
  useWhere: () => ({ place: "day", today: "2026-11-01", span: {}, agenda: {} }),
}));
vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: {} }),
  useCalendarInvitation: () => ({ current: null }),
  useNotice: () => undefined,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => (word: string) => word,
  useTimeZone: () => "UTC",
}));
afterEach(cleanup);
const faceB = { id: "b", state: "plain" };
const drawn = () => store.drawn.mock.lastCall![0].input.events;
const pane = {
  route: { place: "day", sub: "2026-11-01", words: { panel: "agenda" }, open: null, stage: null },
  plan: { device: "desktop" },
  keysHere: true,
} as unknown as Parameters<typeof CalendarBody>[0];

describe("the side agenda draws through the same letters", () => {
  it("says what a later letter of an event changed and keeps one array across a rerender", () => {
    store.faces = [{ id: "a", state: "plain", letter: { cancelled: false, text: "Changed" } }, faceB];
    const view = render(<CalendarBody {...pane} />);
    const first = drawn();
    expect(first.map((face) => face.id)).toEqual(["a", "b"]);
    expect(first[0]).toMatchObject({ waits: true, second: "Changed" });
    expect(first[1]).toBe(faceB);
    view.rerender(<CalendarBody {...pane} />);
    expect(drawn()).toBe(first);
  });

  it("draws a cancelled letter struck over a new array", () => {
    store.faces = [{ id: "a", state: "plain", letter: { cancelled: false, text: "Changed" } }, faceB];
    const view = render(<CalendarBody {...pane} />);
    const before = drawn();
    store.faces = [{ id: "a", state: "plain", letter: { cancelled: true, text: "Cancelled" } }, faceB];
    view.rerender(<CalendarBody {...pane} />);
    const after = drawn();
    expect(after[0]).toMatchObject({ state: "off", waits: true, second: "Cancelled" });
    expect(after[1]).toBe(faceB);
    expect(after).not.toBe(before);
  });
});
