/** @vitest-environment jsdom */
/**
 * A mailbox saved in a second spelling is still one's own: the card must not offer to make an event with oneself,
 * and a mail suggestion from the stored spelling still shows as coming up.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactEvents, ContactNewEvent } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({
  own: [] as string[],
  found: [] as Record<string, unknown>[],
  source: { accountId: "a", mailboxId: "m", from: { address: "desk@xn--bcher-kva.example" } },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      session: { mirrorAccount: "a" },
      engine: { verbRead: () => ({ get: () => mocks.source }) },
    },
    commands: { go: vi.fn(), event: vi.fn() },
  }),
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: "2026-01-01" } }),
}));
vi.mock("../../src/frame/room.js", () => ({ useOwnAddresses: () => mocks.own }));
vi.mock("../../src/calmail/use-occurrences.js", () => ({
  useOccurrencesAhead: () => ({ now: { day: "2026-11-16", minute: 600 }, shown: [] }),
}));
vi.mock("../../src/frommail/index.js", () => ({ useFound: () => ({ rows: mocks.found }) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string, params?: { count: number }) => (key === "more" ? `+${params?.count}` : key),
}));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "12:00" }));
vi.mock("../../src/calendar/use-new-event.js", () => ({ useNewEvent: () => () => {} }));

const DAY = "2026-11-16";

const person = (address: string): ContactOf => ({
  name: "front desk",
  address,
  messageId: "seed",
  anchor: document.createElement("a"),
  slot: "",
});

afterEach(cleanup);

describe("the contact card keeps one's own mailbox out, in either spelling", () => {
  it("holds the new event when the mailbox is stored in the punycode spelling", () => {
    mocks.own = ["desk@xn--bcher-kva.example"];
    const view = render(<ContactNewEvent person={person("desk@bücher.example")} onClose={() => {}} />);
    expect(screen.queryByText("newEvent")).toBeNull();
    view.rerender(<ContactNewEvent person={person("info@bücher.example")} onClose={() => {}} />);
    expect(screen.getByText("newEvent")).toBeDefined();
  });

  it("lists a mail suggestion sent from the stored spelling", () => {
    mocks.own = [];
    mocks.found = [
      {
        id: "one",
        messageId: "msg-one",
        mailboxId: "m",
        title: "Market",
        day: DAY,
        when: { first: DAY, last: DAY, allDay: false, startMinute: 720, endMinute: 750 },
        place: null,
        sourceWords: null,
        fields: {},
        alreadyOn: null,
      },
    ];
    render(<ContactEvents person={person("desk@bücher.example")} onClose={() => {}} />);
    expect(screen.getByText("Market")).toBeDefined();
  });
});
