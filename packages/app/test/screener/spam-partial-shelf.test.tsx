/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScreenerJunk, ScreenerJunkItem } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace, type Asked } from "./screener-world.js";

/**
 * The Spam count only when the held list is whole: a server that cut its held ids at its cap says so, and the
 * section then keeps its incomplete-page path — no total announced. An older server without the flag still counts.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const items: ScreenerJunkItem[] = [
  {
    mailboxId: "mb-1",
    uidValidity: "7",
    uid: 1,
    subject: "Offer 1 from Konto",
    from: { name: "Konto", address: "konto@junk.example" },
    date: "2026-11-10T09:00:00Z",
    messageIdHeader: null,
    seen: false,
    origin: "verdict",
  },
  {
    mailboxId: "mb-1",
    uidValidity: "7",
    uid: 2,
    subject: "Offer 2 from Deals",
    from: { name: "Deals", address: "deals@junk.example" },
    date: "2026-11-10T09:00:00Z",
    messageIdHeader: null,
    seen: false,
    origin: "provider",
  },
];

function junkWith(held: ScreenerJunk["held"]): ScreenerJunk {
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
    held,
  };
}

const cutIds = new Set(Array.from({ length: 500 }, (_, n) => `h${n}`));

describe("the Spam count with the server's held list", () => {
  it("goes silent when the server cut the held ids at its cap", () => {
    mountPlace(modelOf(asked, { spam: [] }), {
      at: "#/screener/spam",
      beside: { ...BESIDE, junk: junkWith({ ids: cutIds, truncated: true }) },
    });
    expect(screen.getByRole("button", { name: "Spam", exact: true }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    const rows = screen.getByRole("list", { name: "Junk" });
    expect(rows.textContent).toContain("Offer 1 from Konto");
    expect(rows.textContent).toContain("Offer 2 from Deals");
  });

  it("stands when the whole held list arrived", () => {
    mountPlace(modelOf(asked, { spam: [] }), {
      at: "#/screener/spam",
      beside: { ...BESIDE, junk: junkWith({ ids: new Set(), truncated: false }) },
    });
    expect(screen.getByRole("button", { name: "Spam 2" }).getAttribute("aria-pressed")).toBe("true");
  });
});
