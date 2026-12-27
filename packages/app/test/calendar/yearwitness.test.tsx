/** @vitest-environment jsdom */
import type { ComponentProps, ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarFirstStep } from "../../src/calendar/CalendarFirstStep.js";
import { RecoveredProposals } from "../../src/calendar/RecoveredProposals.js";

const report = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ clock: "2026-12-31T22:30:00Z" }));

const pending = {
  id: "letter one",
  title: "gathering",
  ref: { day: "2027-01-05" },
  start: { kind: "date", year: 2027, month: 1, day: 5 },
  end: { kind: "date", year: 2027, month: 1, day: 6 },
};
const row = {
  key: "one",
  needsReview: false,
  act: {
    recordId: "record one",
    occurrence: "",
    start: { kind: "date", value: "20270105" },
    end: { kind: "date", value: "20270106" },
  },
};
const port = {
  subscribe: () => () => undefined,
  version: () => 1,
  events: () => [],
  recoveredProposals: () => [row],
} as unknown as ComponentProps<typeof RecoveredProposals>["port"];
const firstStep = { plan: { rail: "sidebar" } } as unknown as ComponentProps<typeof CalendarFirstStep>;

vi.mock("@ohmail/app-logic/session/day-clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/session/day-clock")>()),
  useDayClock: () => new Date(state.clock),
}));
vi.mock("../../src/frame/commands.js", () => ({
  useCalendarInvitation: () => ({ current: null }),
  useReport: () => report,
  useFrame: () => ({
    route: {},
    commands: { go: vi.fn() },
    host: { device: { address: { read: () => "same-place" } }, capabilities: { products: "calendar" } },
  }),
}));
vi.mock("../../src/calsetup/index.js", () => ({ useSetupPort: () => ({ connect: () => undefined }) }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useSharedCalendarSettings: () => undefined }));
vi.mock("../../src/calendar/open-face.js", () => ({ openFace: () => pending }));
vi.mock("../../src/calendar/patterns.js", () => ({
  useMailPatterns: () => false,
  CalendarPatterns: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "Europe/Zurich",
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/ui/calendar", () => ({
  CalendarHead: () => null,
  InvitationCard: ({ when }: { when: string }) => <span>{when}</span>,
}));
vi.mock("@ohmail/ui/base", () => ({
  Empty: () => null,
  Button: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
  state.clock = "2026-12-31T22:30:00Z";
  report.mockClear();
});

it("writes next January's year on the first screen and on the recovered row", () => {
  render(<CalendarFirstStep {...firstStep} />);
  render(<RecoveredProposals port={port} />);
  expect(screen.getAllByText("Tue, 5 Jan 2027")).toHaveLength(2);
});

it("drops the year again once the zone already reads the new year", () => {
  state.clock = "2026-12-31T23:30:00Z";
  const view = render(<CalendarFirstStep {...firstStep} />);
  expect(view.container.textContent).toMatch(/Jan/);
  expect(view.container.textContent).not.toContain("2027");
});
