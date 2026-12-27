/** @vitest-environment jsdom */
/**
 * THE CONTACT CARD'S COMING UP weighs a suggestion's end by the moment where the times can be read, so a train over
 * since the first half of a repeated hour is gone, and one ending after the second half stays.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { readerZones } from "@ohmail/app-logic/calendar";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactEvents } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({
  found: [] as Record<string, unknown>[],
  now: null as Record<string, unknown> | null,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      session: { mirrorAccount: "a" },
      engine: {
        verbRead: () => ({
          get: () => ({ accountId: "a", mailboxId: "m", from: { address: "desk@example.org" } }),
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
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "09:00" }));

const DAY = "2026-10-25";
const person: ContactOf = {
  name: "front desk",
  address: "desk@example.org",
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
    when: { first: DAY, last: DAY, allDay: false, startMinute: 120, endMinute: 150 },
    place: null,
    sourceWords: null,
    fields: { start: { kind: "instant", value: start }, end: { kind: "instant", value: stop } },
    alreadyOn: null,
  };
}

/** One reading at a UTC instant, with the minute of the wall clock the reader sees. */
function at(iso: string, minute: number) {
  mocks.now = { day: DAY, minute, zone: "Europe/Zurich", zones: readerZones(), nowMs: Date.parse(iso) };
}

afterEach(cleanup);

describe("the contact card tells the halves of a repeated hour apart", () => {
  it("keeps a train ending after the first half of the repeated hour", () => {
    at("2026-10-25T00:45:00Z", 165);
    mocks.found = [row("train", "Train", "20261025T010000Z", "20261025T013000Z")];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.getByText("Train")).toBeDefined();
  });

  it("drops a train over since the first half and keeps one ending after the second half", () => {
    at("2026-10-25T01:05:00Z", 125);
    mocks.found = [
      row("early", "Earlier", "20261025T000000Z", "20261025T003000Z"),
      row("train", "Train", "20261025T010000Z", "20261025T013000Z"),
    ];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.queryByText("Earlier")).toBeNull();
    expect(screen.getByText("Train")).toBeDefined();
  });
});
