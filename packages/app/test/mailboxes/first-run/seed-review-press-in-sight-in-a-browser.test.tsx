/** @vitest-environment jsdom */
/**
 * THE SENT-MAIL REVIEW'S PRESS STAYS IN SIGHT. A person who wrote to hundreds of people gets a list of hundreds of
 * rows. The press that lets them in, and "Not now" beside it, stand in the window as the review opens, in a desktop
 * window as on a phone: they stand ABOVE the list (owner, 1 Dec 2026: "the CTA should be above the fold and the list
 * filterable below"), the list scrolls in its own box under them, and its last row can be reached. The review once
 * drew its presses under the last row, a whole list's height below the window.
 * Drawn in jsdom over a wire double, laid out in Chromium under every sheet the product page loads and the first run's.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SeedOffer } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import {
  useSeedReview,
  type SeedReviewWireLike,
} from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import { Stage } from "../../../src/frame/Stage.js";
import { SeedReview } from "../../../src/mailboxes/first-run/SeedReview.js";
import { sayOf } from "../../../src/mailboxes/first-run/words.js";
import { TextProvider, useTextLookup } from "../../../src/text/index.js";
import screener from "../../../messages/screener.en.json" with { type: "json" };
import { chromium, pageOf } from "../../support/browser-page.js";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const OWN = ["packages/app/src/mailboxes/first-run/placement.css"];
const PEOPLE = 300;
const REVIEW = {
  candidates: Array.from({ length: PEOPLE }, (_, i) => ({
    address: `person-${i}@lichtgrat.example`,
    name: `Person ${i}`,
    messages: 2,
    lastWrittenAt: null,
    alreadyDecided: false,
  })),
  excluded: [],
  scannedMessages: 2 * PEOPLE,
  truncated: false,
};
const offer: SeedOffer = {
  owed: true,
  reopened: false,
  fresh: false,
  reopen: vi.fn(),
  later: vi.fn(),
  nothingToDecide: vi.fn(),
  done: vi.fn(),
};
const wire: SeedReviewWireLike = { read: async () => REVIEW, confirm: async () => ({}) };

function Review() {
  const review = useSeedReview({ wire, onDone: offer.done, freshOnly: false, asOf: null });
  return <SeedReview review={review} offer={offer} say={sayOf(useTextLookup())} />;
}

async function drawn(): Promise<string> {
  render(
    <TextProvider locale="en" messages={screener as never} timeZone="UTC">
      <div className="oh-root" style={{ position: "fixed", inset: 0 }}>
        <Stage open label="Setup">
          <Review />
        </Stage>
      </div>
    </TextProvider>,
  );
  await act(async () => {});
  const html = document.body.innerHTML;
  act(() => cleanup());
  return html;
}

type Room = { device: "desktop" | "phone"; width: number; height: number };

async function placed(face: "paper" | "mono", room: Room) {
  const html = await drawn();
  const root = `data-face="${face}" data-scheme="light" data-device="${room.device}" data-touch="${room.device === "phone" ? 1 : 0}"`;
  const tab = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
  try {
    await tab.setContent(
      pageOf({ html, root }, "", OWN).replace('data-face="paper" data-theme', "data-theme"),
    );
    return await tab.evaluate(() => {
      const inSight = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
      };
      const buttons = [...document.querySelectorAll("button")];
      const press = buttons.find((b) => /^Let \d+ into Ohbox$/.test(b.textContent ?? ""))!;
      const later = buttons.find((b) => b.textContent === "Not now")!;
      const rows = document.querySelectorAll('[role="checkbox"]');
      const last = rows[rows.length - 1]!;
      const above = press.getBoundingClientRect().bottom <= rows[0]!.getBoundingClientRect().top;
      const before = { press: inSight(press), later: inSight(later), last: inSight(last), above };
      /* To the list's end, in whichever box scrolls it; the last row then stands in the window, clear of the presses. */
      for (let box = last.parentElement; box; box = box.parentElement) box.scrollTop = box.scrollHeight;
      const clear = (a: DOMRect, b: DOMRect) =>
        a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right;
      const reached = inSight(last) && clear(last.getBoundingClientRect(), press.getBoundingClientRect());
      return {
        rows: rows.length,
        before,
        after: { press: inSight(press), later: inSight(later), last: reached },
      };
    });
  } finally {
    await tab.close();
  }
}

const DESKTOP: Room = { device: "desktop", width: 1440, height: 900 };

describe("the sent-mail review of three hundred people", () => {
  it.each(["paper", "mono"] as const)(
    "in a desktop window, in the %s face, shows its presses as it opens and keeps them while the list scrolls",
    async (face) => {
      const at = await placed(face, DESKTOP);
      expect(at.rows).toBe(PEOPLE);
      expect(at.before).toEqual({ press: true, later: true, last: false, above: true });
      expect(at.after).toEqual({ press: true, later: true, last: true });
    },
    60_000,
  );

  it("on a phone keeps its presses at the foot, as every step does, and the list scrolls over them", async () => {
    const at = await placed("paper", { device: "phone", width: 390, height: 844 });
    expect(at.before).toEqual({ press: true, later: true, last: false, above: false });
    expect(at.after).toEqual({ press: true, later: true, last: true });
  }, 60_000);
});
