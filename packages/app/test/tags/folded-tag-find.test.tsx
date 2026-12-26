/** @vitest-environment jsdom */
/** A closed tag group still holds its matches, so the list must not say nothing matches. */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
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

const at = (id: string, subject: string, labels: string[]): EngineMessage => {
  const date = new Date(Date.UTC(2026, 10, 10)).toISOString();
  return letter(id, { subject, labels, date, arrivedAt: date });
};

const words = () =>
  [...document.querySelectorAll(".oh-listline-words")].map((node) => node.textContent ?? "").join(" ");

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

it("keeps counting the matching letters of a closed tag group", () => {
  listSeat({ letters: [at("a", "Kiln", ["t1"])], more: MORE, first: "#/tag" });
  const filter = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Search Tags" }), { target: { value } });
  filter("kiln");
  const fold = document.querySelector<HTMLButtonElement>(
    'section[aria-label="Invoices"] .oh-groupheading button',
  )!;
  fireEvent.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(words()).not.toContain("Nothing in Tags matches");
  filter("quartz");
  expect(words()).toContain("quartz");
});
