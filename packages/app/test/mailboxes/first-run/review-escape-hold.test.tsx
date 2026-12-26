/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeedOffer } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import {
  useSeedReview,
  type SeedReviewWireLike,
} from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import { SeedReview } from "../../../src/mailboxes/first-run/SeedReview.js";
import { sayOf } from "../../../src/mailboxes/first-run/words.js";
import { TextProvider, useTextLookup } from "../../../src/text/index.js";
import screener from "../../../messages/screener.en.json" with { type: "json" };

/**
 * A held Escape in Find: the first press widens the list, the held repeat must not then act as "Not now".
 * One candidate, nothing excluded, the offer watched by spies.
 */
const settle = (): Promise<void> => act(async () => {});
const wireWith = (confirm: SeedReviewWireLike["confirm"]): SeedReviewWireLike => ({
  read: async () => ({
    candidates: [
      {
        address: "ada@lichtgrat.example",
        name: "Ada",
        messages: 4,
        lastWrittenAt: null,
        alreadyDecided: false,
      },
    ],
    excluded: [],
    scannedMessages: 1,
    truncated: false,
  }),
  confirm,
});
const offerSpy = (): SeedOffer => ({
  owed: true,
  reopened: false,
  fresh: false,
  reopen: vi.fn(),
  later: vi.fn(),
  nothingToDecide: vi.fn(),
  done: vi.fn(),
});

function Review({ wire, offer }: { wire: SeedReviewWireLike; offer: SeedOffer }) {
  const review = useSeedReview({
    wire,
    onDone: offer.done,
    freshOnly: offer.fresh,
    asOf: null,
    onNothingToDecide: offer.nothingToDecide,
  });
  return <SeedReview review={review} offer={offer} say={sayOf(useTextLookup())} />;
}
const draw = (wire: SeedReviewWireLike, o: SeedOffer) =>
  render(
    <TextProvider locale="en" messages={screener as never} timeZone="UTC">
      <Review wire={wire} offer={o} />
    </TextProvider>,
  );

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("a held Escape in Find", () => {
  it("clears the filter on the first press and holds on the repeat", async () => {
    const confirm = vi.fn(async () => ({}));
    const o = offerSpy();
    draw(wireWith(confirm), o);
    await settle();
    const box = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    fireEvent.change(box, { target: { value: "A" } });
    expect((box as HTMLInputElement).value).toBe("A");
    fireEvent.keyDown(box, { key: "Escape" });
    expect((box as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(box, { key: "Escape", repeat: true });
    expect(o.later).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("defers the review once on one Escape with the field empty", async () => {
    const confirm = vi.fn(async () => ({}));
    const o = offerSpy();
    draw(wireWith(confirm), o);
    await settle();
    const box = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(o.later).toHaveBeenCalledTimes(1);
  });
});
