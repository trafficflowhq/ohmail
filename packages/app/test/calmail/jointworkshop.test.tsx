/** @vitest-environment jsdom */
/**
 * A jointly written letter counts for both authors: a meeting named on a letter Alex and Desk wrote
 * together must show on the Desk contact card too, not only on the sender's.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactEvents } from "../../src/calmail/contact.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

const mocks = vi.hoisted(() => ({
  found: [] as Record<string, unknown>[],
  source: undefined as Record<string, unknown> | undefined,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      session: { mirrorAccount: "a" },
      engine: {
        verbRead: () => ({
          get: (_kind: string, id: string) =>
            id === "msg-one"
              ? mocks.source
              : { accountId: "a", mailboxId: "m", from: { address: "desk@example.org" } },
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
function contact(name: string, address: string): ContactOf {
  return { name, address, messageId: "seed", anchor: document.createElement("a"), slot: "" };
}
const person = contact("front desk", "desk@example.org");
const other = contact("alex", "alex@example.org");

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

afterEach(cleanup);

describe("the contact card lists a meeting on a letter the person co-wrote", () => {
  it("lists the workshop for the second author when the letter names both", () => {
    mocks.source = {
      accountId: "a",
      mailboxId: "m",
      from: { address: "alex@example.org" },
      authors: [{ address: "alex@example.org" }, { address: "DESK@example.org" }],
      to: [],
    };
    mocks.found = [row("one", "workshop", 720, 750)];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.getAllByText("workshop")).toHaveLength(1);
  });

  it("leaves a recipient out and shows the first author the letter itself", () => {
    mocks.source = {
      accountId: "a",
      mailboxId: "m",
      from: { address: "alex@example.org" },
      to: [{ address: "desk@example.org" }],
    };
    mocks.found = [row("one", "workshop", 720, 750)];
    render(<ContactEvents person={person} onClose={() => {}} />);
    expect(screen.queryByText("workshop")).toBeNull();
    cleanup();
    render(<ContactEvents person={other} onClose={() => {}} />);
    expect(screen.getByText("workshop")).toBeDefined();
  });
});
