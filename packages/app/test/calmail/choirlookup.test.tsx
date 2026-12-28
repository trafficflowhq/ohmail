/** @vitest-environment jsdom */
// The contact card's "coming up" action must name what it does: a search for events, not a list of all.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/calmail.en.json";
import de from "../../messages/calmail.de.json";
import { ContactEvents } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({
  found: [] as Record<string, unknown>[],
  locale: "en" as string,
  go: vi.fn(),
  close: vi.fn(),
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
    commands: { go: mocks.go, event: vi.fn() },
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
  useLocale: () => mocks.locale,
  useText: (ns: string) => (key: string, params?: { count: number }) => {
    if (ns === "calmail" && key === "allEvents") {
      const table = mocks.locale === "de" ? de : en;
      return table.calmail.allEvents;
    }
    return key === "more" ? `+${params?.count}` : key;
  },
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
function row(id: string, title: string, start: number | null, end: number | null) {
  return {
    id,
    messageId: `msg-${id}`,
    mailboxId: "m",
    title,
    day: DAY,
    when: { first: DAY, last: DAY, allDay: false, startMinute: start, endMinute: end },
    place: null,
    sourceWords: null,
    fields: {},
    alreadyOn: null,
  };
}
function open(locale: string) {
  mocks.locale = locale;
  mocks.found = [row("two", "glaze test", 720, 750)];
  render(<ContactEvents person={person} onClose={mocks.close} />);
}
const cases: [string, string][] = [
  ["en", "Search events"],
  ["de", "Termine suchen"],
];
afterEach(() => {
  cleanup();
  mocks.go.mockClear();
  mocks.close.mockClear();
});

describe("the contact card names its search action", () => {
  it.each(cases)("offers %s menu item %s", (locale, label) => {
    open(locale);
    expect(screen.getByRole("menuitem", { name: label })).toBeDefined();
  });

  it.each(cases)("closing once and going to the search on the %s item", (locale, label) => {
    open(locale);
    screen.getByRole("menuitem", { name: label }).click();
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.go).toHaveBeenCalledTimes(1);
    expect(mocks.go).toHaveBeenCalledWith({ place: "calsearch" });
  });
});
