/** @vitest-environment jsdom */
/** A letter wearing two tags is counted once in the reading column's blank sentence. */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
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

const at = (id: string, over: Partial<EngineMessage> = {}): EngineMessage =>
  letter(id, {
    date: new Date(Date.UTC(2026, 10, 10)).toISOString(),
    arrivedAt: new Date(Date.UTC(2026, 10, 10)).toISOString(),
    ...over,
  });

const label = () => document.querySelector(".oh-blankcolumn-label")?.textContent;

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
});

it("counts a letter carrying two tags once in the unread sentence", () => {
  listSeat({
    letters: [
      at("a", { subject: "Two tags one letter", labels: ["t1", "t2"] }),
      at("b", { subject: "Family letter", labels: ["t2"] }),
      at("c", { subject: "Read and tagged", labels: ["t1", "t2"], unread: false }),
    ],
    more: MORE,
    first: "#/tag",
  });
  expect(label()).toBe("2 unread");
});

it("counts the unread rows of a second mount with one tag each", () => {
  listSeat({
    letters: [
      at("a", { subject: "Invoices letter", labels: ["t1"] }),
      at("b", { subject: "Read family", labels: ["t2"], unread: false }),
    ],
    more: MORE,
    first: "#/tag",
  });
  expect(label()).toBe("1 unread");
});
