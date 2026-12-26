/**
 * A receipt shows the event's own end when the ticket names one, and the start alone otherwise, the way From mail
 * does. The end comes from the suggestion's proposed time, not from a duration the receipt invents.
 */
/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { letter } from "../reader/support/fake-mail.js";
import { ReceiptEvents, useReceiptEventRows } from "../../src/stream/ReceiptEvents.js";

const data = vi.hoisted(() => ({
  day: "2026-11-16",
  record: {
    id: "r",
    messageId: "m",
    mailboxId: "b",
    proposed: { end: null as { kind: string; value: string; zone: string } | null },
  },
  row: {
    id: "r",
    day: "2026-11-16",
    title: "Train",
    place: null,
    alreadyOn: null,
    when: { first: "2026-11-16", last: "2026-11-16", startMinute: 540, endMinute: 615, allDay: false },
  },
}));

vi.mock("@ohmail/ui/calendar", () => ({
  FoundEventRow: ({ when }: { when: string }) => <>{when}</>,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: {} },
      features: { calendar: { places: { frommail: {} } } },
      engine: { store: { entries: () => [{ entity: data.record }] } },
    },
    commands: {},
  }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false }));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({ rows: [data.row], today: data.day, target: null }),
  useAdd: () => ({}),
  useDismissFound: () => null,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText:
    () =>
    (key: string, values: Record<string, string> = {}) =>
      key === "span" ? `${values.from}–${values.to}` : key,
}));
vi.mock("../../src/invitations/index.js", async () => {
  const words = await import("../../src/invitations/words.js");
  return { whenOf: words.whenOf };
});

const message = letter("m", { mailboxId: "b" });

function Rows() {
  return <>{useReceiptEventRows(message)}</>;
}

const shown = () =>
  renderToStaticMarkup(
    <ReceiptEvents>
      <Rows />
    </ReceiptEvents>,
  );

it("shows the end the ticket names", () => {
  data.record.proposed.end = { kind: "zoned", value: "20261116T101500", zone: "Europe/Zurich" };
  data.row.when.endMinute = 615;
  expect(shown()).toContain("Mon 16 Nov, 09:00–10:15");
});

it("shows the start alone when the ticket names no end", () => {
  data.record.proposed.end = null;
  data.row.when.endMinute = 570;
  const html = shown();
  expect(html).toContain("Mon 16 Nov, 09:00");
  expect(html).not.toContain("–");
});
