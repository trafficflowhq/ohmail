/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenerJunk, ScreenerJunkItem } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace } from "./screener-world.js";

/**
 * The Junk key's trail: while `j` and `k` step down the mail server's Junk folder, the row the cursor went to is
 * brought to the nearest edge, as in every other list column; a step at the end of the list reveals nothing.
 */

let asked: { flushes: number };
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const item = (uid: number, subject: string): ScreenerJunkItem => ({
  mailboxId: "mb-1",
  uidValidity: "7",
  uid,
  subject,
  from: { name: "shop", address: `shop-${uid}@junk.example` },
  date: "2026-11-10T09:00:00Z",
  messageIdHeader: null,
  seen: false,
  origin: "provider",
});

function junkOf(): ScreenerJunk {
  const items = [item(1, "One"), item(2, "Two")];
  return {
    supported: true,
    phase: "ready",
    items,
    visible: items,
    mailboxes: [{ id: "mb-1", address: "me@home.example", window: "ok" }],
    nextCursor: null,
    olderLoading: false,
    reload: () => undefined,
    loadOlder: () => undefined,
    bodyFor: (i) => ({ phase: "ready", text: `The text of ${i.uid}` }),
    openBody: () => undefined,
    rescue: () => undefined,
    rescuing: () => false,
    dismissRescue: () => undefined,
    search: {
      query: "",
      setQuery: () => undefined,
      phase: "idle",
      hits: [],
      localCount: 0,
      mailboxes: [],
      truncated: false,
      searchServer: () => undefined,
    },
  };
}

const press = (key: string) => act(() => fireEvent.keyDown(document.body, { key }));
const reading = () => screen.getByRole("region", { name: "Reading" });

/** A recording scrollIntoView on every Junk row, after the mount's own reveal has happened. */
const rowSpies = (): ReturnType<typeof vi.fn>[] => {
  const rows = screen.getByRole("list", { name: "Junk" }).querySelectorAll<HTMLElement>(".oh-row[data-id]");
  return Array.from(rows, (row) => {
    const spy = vi.fn();
    row.scrollIntoView = spy;
    return spy;
  });
};

describe("the selected Junk letter stays in view while stepping down the list", () => {
  it("stepping down brings the second row to the nearest edge, once, and only it", () => {
    mountPlace(modelOf(asked), { at: "#/screener/spam", beside: { ...BESIDE, junk: junkOf() } });
    const [first, second] = rowSpies();
    press("j");
    expect(reading().textContent).toContain("Two");
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith({ block: "nearest" });
    expect(first).not.toHaveBeenCalled();
  });

  it("a step at the end reveals nothing; going back reveals the first row once", () => {
    mountPlace(modelOf(asked), { at: "#/screener/spam", beside: { ...BESIDE, junk: junkOf() } });
    const [first, second] = rowSpies();
    press("j");
    expect(second).toHaveBeenCalledTimes(1);
    press("j");
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    press("k");
    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith({ block: "nearest" });
    expect(reading().textContent).toContain("One");
  });
});
