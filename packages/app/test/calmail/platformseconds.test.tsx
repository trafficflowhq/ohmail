/** @vitest-environment jsdom */
/**
 * THE CONTACT CARD'S COMING UP weighs a suggestion's end by the moment wherever the times can be read as a span, so
 * a train floating on the reader's clock and ending seconds after ten is still on at ten, and one ending at
 * exactly ten is gone.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { readerZones } from "@ohmail/app-logic/calendar";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactEvents } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({
  found: [] as Record<string, unknown>[],
  now: null as Record<string, unknown> | null,
  sender: ["desk", "example.invalid"].join("@"),
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      session: { mirrorAccount: "a" },
      engine: {
        verbRead: () => ({
          get: () => ({ accountId: "a", mailboxId: "m", from: { address: mocks.sender } }),
        }),
      },
    },
    commands: { go: vi.fn(), event: vi.fn() },
  }),
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: "2026-01-01" } }),
}));
vi.mock("../../src/frame/room.js", () => ({ useOwnAddresses: () => [] }));
vi.mock("../../src/calmail/use-occurrences.js", () => ({
  useOccurrencesAhead: () => ({ now: mocks.now, shown: [] }),
}));
vi.mock("../../src/frommail/index.js", () => ({ useFound: () => ({ rows: mocks.found }) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "09:30" }));

const DAY = "2026-12-28";
const person: ContactOf = {
  name: "front desk",
  address: mocks.sender,
  messageId: "seed",
  anchor: document.createElement("a"),
  slot: "",
};

function row(id: string, title: string, start: string, stop: string) {
  return {
    id,
    messageId: `msg-${id}`,
    mailboxId: "m",
    title,
    day: DAY,
    when: { first: DAY, last: DAY, allDay: false, startMinute: 570, endMinute: 600 },
    place: null,
    sourceWords: null,
    fields: { start: { kind: "floating", value: start }, end: { kind: "floating", value: stop } },
    alreadyOn: null,
  };
}

afterEach(cleanup);

describe("the contact card weighs a floating train by the moment", () => {
  it("keeps a train ending seconds after ten", () => {
    mocks.now = {
      day: DAY,
      minute: 600,
      zone: "Europe/Zurich",
      zones: readerZones(),
      nowMs: Date.parse("2026-12-28T09:00:00Z"),
    };
    mocks.found = [row("train", "Train", "20261228T093000", "20261228T100030")];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.getByText("Train")).toBeDefined();
  });

  it("drops a tram ending at exactly ten", () => {
    mocks.now = {
      day: DAY,
      minute: 600,
      zone: "Europe/Zurich",
      zones: readerZones(),
      nowMs: Date.parse("2026-12-28T09:00:00Z"),
    };
    mocks.found = [row("tram", "Tram", "20261228T093000", "20261228T100000")];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.queryByText("Tram")).toBeNull();
  });
});
