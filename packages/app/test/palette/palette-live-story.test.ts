import { describe, expect, it, vi } from "vitest";
import type { IconName } from "@ohmail/ui/base";
import type { OfferFeed } from "../../src/frame/contract.js";
import { liveOffer, rowsOf } from "../../src/palette/order.js";

/**
 * TWO SOURCES ADVERTISING ONE COMMAND. A disabled first offer keeps the duplicate behind it from running, and after
 * every change the press follows the first offer as it stands now.
 */

/** The offer shape without the readonly, so a walk can change it in place. */
type MutableOffer = {
  id: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  run: () => void;
};

const STEPS = 32;

function offerAt(id: string, label: string): MutableOffer {
  return { id, label, icon: "folder", run: vi.fn() };
}

function makeWorld() {
  const mail: MutableOffer[] = [];
  const calendar: MutableOffer[] = [];
  const mailFeed: OfferFeed = {
    source: "mail",
    onScreen: true,
    shape: "mail shape",
    read: () => mail,
  };
  const calendarFeed: OfferFeed = {
    source: "calendar",
    onScreen: false,
    shape: "calendar shape",
    read: () => calendar,
  };
  return { lists: { mail, calendar }, feeds: [mailFeed, calendarFeed] };
}

/** One draw of the walk: advance the state, then take one of n choices from it. */
function drawer(seed: number) {
  let s = seed >>> 0;
  return (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

describe("two sources advertising one command", () => {
  it("a disabled first offer keeps the duplicate behind it from running", () => {
    const { lists, feeds } = makeWorld();
    const first = offerAt("mail.open", "first feed open");
    first.disabled = true;
    const second = offerAt("mail.open", "second feed open");
    const calendar = offerAt("calendar.open", "second feed calendar");
    lists.mail.push(first);
    lists.calendar.push(second, calendar);

    const rows = rowsOf(feeds, [], "Ctrl");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.id).toBe("mail.open");
    expect(rows[0]?.disabled).toBe(true);
    expect(rows[1]?.disabled).toBeUndefined();
    expect(liveOffer(feeds, "mail.open")).toBeNull();

    lists.mail.splice(0, 1);
    const live = liveOffer(feeds, "mail.open");
    expect(live).not.toBeNull();
    live?.run();
    expect(second.run).toHaveBeenCalledTimes(1);
    expect(first.run).not.toHaveBeenCalled();
    expect(calendar.run).not.toHaveBeenCalled();
  });

  for (const seed of [21, 22]) {
    describe(`the walk from seed ${seed}`, () => {
      it("presses only what the first offer now is", () => {
        const { lists, feeds } = makeWorld();
        lists.mail.push(offerAt("mail.open", "first feed open"));
        lists.calendar.push(
          offerAt("mail.open", "second feed open"),
          offerAt("calendar.open", "second feed calendar"),
        );
        expect(rowsOf(feeds, [], "Ctrl")).toHaveLength(2);

        const next = drawer(seed);
        for (let step = 0; step < STEPS; step++) {
          const at = `seed ${seed} step ${step}`;
          const list = lists[next(2) === 0 ? "mail" : "calendar"];
          const change = next(4);
          const found = list.find((o) => o.id === "mail.open");
          if (change === 0 && found) found.disabled = !found.disabled;
          else if (change === 1 && found) found.run = vi.fn();
          else if (change === 2) {
            const where = list.findIndex((o) => o.id === "mail.open");
            if (where >= 0) list.splice(where, 1);
          } else {
            // A missing offer only responds to restore.
            if (found) found.disabled = false;
            else
              list.push(offerAt("mail.open", list === lists.mail ? "first feed open" : "second feed open"));
          }

          for (const l of [lists.mail, lists.calendar]) {
            const ids = l.map((o) => o.id);
            expect(new Set(ids).size, `${at}: one offer per id`).toBe(ids.length);
          }

          vi.clearAllMocks();
          const rows = rowsOf(feeds, [], "Ctrl");
          const seen = new Set<string>();
          const wantIds: string[] = [];
          const wantLabels: string[] = [];
          for (const feed of feeds)
            for (const offer of feed.read())
              if (!seen.has(offer.id)) {
                seen.add(offer.id);
                wantIds.push(offer.id);
                wantLabels.push(offer.label);
              }
          expect(
            rows.map((r) => r.id),
            `${at}: ids`,
          ).toEqual(wantIds);
          expect(
            rows.map((r) => r.label),
            `${at}: labels`,
          ).toEqual(wantLabels);

          const live = liveOffer(feeds, "mail.open");
          if (live) live.run();
          for (const feed of feeds)
            for (const offer of feed.read())
              if (offer === live)
                expect(vi.mocked(offer.run), `${at}: the live one runs`).toHaveBeenCalledTimes(1);
              else expect(vi.mocked(offer.run), `${at}: the rest stay still`).not.toHaveBeenCalled();
        }
      });
    });
  }
});
