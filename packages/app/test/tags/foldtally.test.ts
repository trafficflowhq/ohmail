/** @vitest-environment jsdom */
/** A closed tag group still holds its unread, so the reading column keeps its tally. */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const TAG = (id: string, name: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt: "2026-01-01",
});
const MORE = { "tag:t1": TAG("t1", "Invoices"), "tag:t2": TAG("t2", "Family") };

const at = (id: string, subject: string, labels: string[], unread: boolean): EngineMessage => {
  const date = new Date(Date.UTC(2026, 10, 10)).toISOString();
  const from = { name: null, address: "post@studio.example" };
  return letter(id, { subject, labels, unread, from, date, arrivedAt: date });
};

const label = () => document.querySelector(".oh-blankcolumn-label")?.textContent;

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

it("keeps the unread tally across folding, clearing the filter and reopening", async () => {
  listSeat({
    letters: [
      at("a", "Kiln", ["t1"], true),
      at("b", "Glass", ["t2"], true),
      at("c", "Kiln", ["t1", "t2"], false),
    ],
    more: MORE,
    first: "#/tag",
  });
  const filter = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Search Tags" }), { target: { value } });
  filter("kiln");
  await vi.waitFor(() => expect(label()).toBe("1 unread"));
  const fold = document.querySelector<HTMLButtonElement>(
    'section[aria-label="Invoices"] .oh-groupheading button',
  )!;
  fireEvent.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(label()).toBe("1 unread");
  filter("");
  await vi.waitFor(() => expect(fold.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.click(fold);
  await vi.waitFor(() => expect(fold.getAttribute("aria-expanded")).toBe("true"));
  await vi.waitFor(() => expect(label()).toBe("2 unread"));
});
