/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScreenerJunk, ScreenerJunkItem } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * Walking on with j to the next Junk letter starts that letter at its heading: the reading sheet is scoped to the
 * letter's key, so the scroller is new at its top instead of keeping the previous letter's scroll.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const item = (uid: number, name: string): ScreenerJunkItem => ({
  mailboxId: "mb-1",
  uidValidity: "7",
  uid,
  subject: `Offer ${uid} from ${name}`,
  from: { name, address: `${name.toLowerCase()}@junk.example` },
  date: "2026-11-10T09:00:00Z",
  messageIdHeader: null,
  seen: false,
  origin: "provider",
});

const items = [item(1, "Konto"), item(2, "Deals")];
const junk: ScreenerJunk = {
  supported: true,
  phase: "ready",
  items,
  visible: items,
  mailboxes: [{ id: "mb-1", address: "me@home.example", window: "ok" }],
  nextCursor: null,
  olderLoading: false,
  reload: () => {},
  loadOlder: () => {},
  bodyFor: (i) => ({ phase: "ready", text: "Ticket " + i.uid + " Booking confirmation".repeat(120) }),
  openBody: () => {},
  rescue: () => {},
  rescuing: () => false,
  dismissRescue: () => {},
  search: {
    query: "",
    setQuery: () => {},
    phase: "idle",
    hits: [],
    localCount: 0,
    mailboxes: [],
    truncated: false,
    searchServer: () => {},
  },
};

const SPAM = [{ pinned: false, sender: sender("spammy", "Spammy Sender", { segment: "spam" }) }];
const reading = () => screen.getByRole("region", { name: "Reading" });
const scroller = () => reading().querySelector<HTMLElement>("[data-reading-scroll]")!;
const press = (key: string) =>
  act(() => {
    fireEvent.keyDown(document.body, { key });
  });
const mountJunk = () =>
  mountPlace(modelOf(asked, { spam: SPAM as never }), {
    at: "#/screener/spam",
    room: "desktop",
    beside: { ...BESIDE, junk },
  });

describe("walking on in Junk starts the next letter at its heading", () => {
  it("a rerender of the same letter keeps the scroll, and walking on starts the next letter at its top", () => {
    const world = mountJunk();
    scroller().scrollTop = 640;
    world.again(modelOf(asked, { spam: SPAM as never }));
    expect(scroller().scrollTop).toBe(640);
    press("j");
    expect(reading().textContent).toContain("Ticket 2");
    expect(scroller().scrollTop).toBe(0);
  });
});
