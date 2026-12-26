/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { shelfFacts } from "../../src/screener/list/shelf-facts.js";

vi.mock("../../src/reader/contact/route-sender.js", () => ({ ROUTE_PLACES: [] }));

type Args = Parameters<typeof shelfFacts>;

const model = { refused: () => false } as unknown as Args[2];

const t = ((key: string, values?: { count?: number }) =>
  key === "markedByYou" ? "By you" : `${values?.count ?? 0} held`) as unknown as Args[3];

function facts(row: unknown, segment: unknown) {
  return shelfFacts(...([row, segment, model, t] as unknown as Args));
}

function senderWith(held: { id: string }[]) {
  return {
    id: "s",
    segment: "spam",
    from: { address: "stranger@example.invalid" },
    held,
  } as unknown as Args[0];
}

it("speaks a pinned spam sender's origin and letter count in the row's order", () => {
  const sender = senderWith([{ id: "a" }, { id: "b" }]);
  const pinned = facts({ sender, pinned: true }, "spam");
  expect(pinned.labels).toEqual(["By you", "2 held"]);
  expect(pinned.spoken).toBe("By you · 2 held");
});

it("speaks the letter count of a sender passed directly on the screened section", () => {
  const sender = senderWith([{ id: "a" }, { id: "b" }]);
  const screened = facts(sender, "screened");
  expect(screened.labels).toEqual(["2 held"]);
  expect(screened.spoken).toBe("2 held");
});

it("stays silent for a single unpinned spam sender with no detection", () => {
  const sender = senderWith([{ id: "a" }]);
  const plain = facts(sender, "spam");
  expect(plain.labels).toEqual([]);
  expect(plain.spoken).toBeUndefined();
});
