/** @vitest-environment jsdom */
/**
 * THE CONTACT CARD'S COMING UP keeps finished mail suggestions out of the way: what ended by now is not listed, so a
 * finished meeting cannot crowd out the person's next appointment.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactEvents } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({ found: [] as Record<string, unknown>[] }));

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
  useOccurrencesAhead: () => ({ now: { day: "2026-11-16", minute: 600 }, shown: [] }),
}));
vi.mock("../../src/frommail/index.js", () => ({ useFound: () => ({ rows: mocks.found }) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string, params?: { count: number }) => (key === "more" ? `+${params?.count}` : key),
}));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "09:00" }));

const DAY = "2026-11-16";
const person: ContactOf = {
  name: "front desk",
  address: "desk@example.org",
  messageId: "seed",
  anchor: document.createElement("a"),
  slot: "",
};

function row(id: string, title: string, start: number | null, end: number | null, allDay = false) {
  return {
    id,
    messageId: `msg-${id}`,
    mailboxId: "m",
    title,
    day: DAY,
    when: { first: DAY, last: DAY, allDay, startMinute: start, endMinute: end },
    place: null,
    sourceWords: null,
    fields: {},
    alreadyOn: null,
  };
}

afterEach(cleanup);

describe("the contact card keeps finished mail suggestions out of the coming up", () => {
  it("lists only the suggestions that are not over at ten in the morning", () => {
    mocks.found = [
      row("one", "kiln firing", 480, 510),
      row("two", "glaze test", 720, 750),
      row("three", "studio visit", 800, 830),
      row("four", "clay order", 810, 840),
    ];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.queryByText("kiln firing")).toBeNull();
    expect(screen.getByText("glaze test")).toBeDefined();
    expect(screen.getByText("studio visit")).toBeDefined();
    expect(screen.getByText("clay order")).toBeDefined();
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it("keeps a whole-day suggestion today and one running past now", () => {
    mocks.found = [row("whole", "market day", null, null, true), row("long", "workshop", 540, 630)];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.getByText("market day")).toBeDefined();
    expect(screen.getByText("workshop")).toBeDefined();
  });
});
