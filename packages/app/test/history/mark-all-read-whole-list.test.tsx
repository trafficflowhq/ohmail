/** @vitest-environment jsdom */
/**
 * HISTORY'S MARK ALL READ COVERS THE WHOLE LIST: the list draws only the rows near the screen, and the press means
 * every letter the head counts. The letters below the drawn part, and those drawn under their conversation's latest,
 * turn read too; a search narrows the press to what it found.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const at = (day: number): string => new Date(Date.UTC(2026, 10, 1, 9) - day * 86_400_000).toISOString();

/** Eighty letters, more than the list draws at once: every second one unread, two of them one conversation. */
const MANY: readonly EngineMessage[] = Array.from({ length: 80 }, (_, i) =>
  letter(`l${i}`, {
    subject: i >= 70 ? `Boat shed ${i}` : `Letter ${i}`,
    unread: i % 2 === 0,
    threadId: i === 60 || i === 62 ? "boat" : `t${i}`,
    date: at(i),
    arrivedAt: at(i),
  }),
);
const unreadOf = (letters: readonly EngineMessage[]): string[] =>
  letters.filter((m) => m.unread).map((m) => m.id);

const rows = (): number => document.querySelectorAll(".oh-row-open").length;
const marked = (mail: { mutations: readonly unknown[] }): string[] =>
  mail.mutations.flatMap((m) => {
    const one = m as { kind?: string; messageIds?: string[] };
    return one.kind === "mark_seen" ? (one.messageIds ?? []) : [];
  });
const pressMarkAll = (): void => {
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Mark all read/ }));
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("History's Mark all read", () => {
  it("turns every unread letter of the list read, past the drawn part too", async () => {
    const { mail } = listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await act(async () => {});
    expect(rows(), "the list draws a part of its letters").toBeLessThan(MANY.length);
    pressMarkAll();
    await waitFor(() => expect(marked(mail).length).toBeGreaterThan(0));
    expect(marked(mail).sort()).toEqual(unreadOf(MANY).sort());
  });

  it("under a search, turns only what the search found", async () => {
    const { mail } = listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    fireEvent.change(await screen.findByRole("textbox", { name: "Search History" }), {
      target: { value: "boat shed" },
    });
    await waitFor(() => expect(rows()).toBe(10));
    pressMarkAll();
    await waitFor(() => expect(marked(mail).length).toBeGreaterThan(0));
    expect(marked(mail).sort()).toEqual(unreadOf(MANY.slice(70)).sort());
  });
});
