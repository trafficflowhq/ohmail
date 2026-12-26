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
 * Escape from an input method mid-composition (keyCode 229) ends the composing character and belongs to the input
 * method: it must not clear the filter nor act as "Not now", even when isComposing reads false. One candidate, the
 * offer watched by spies.
 */
const settle = (): Promise<void> => act(async () => {});
const wire: SeedReviewWireLike = {
  read: async () => ({
    candidates: [
      {
        address: "someone@lichtgrat.example",
        name: null,
        messages: 3,
        lastWrittenAt: null,
        alreadyDecided: false,
      },
    ],
    excluded: [],
    scannedMessages: 1,
    truncated: false,
  }),
  confirm: vi.fn(async () => ({})),
};
const offerSpy = (): SeedOffer => ({
  owed: true,
  reopened: false,
  fresh: false,
  reopen: vi.fn(),
  later: vi.fn(),
  nothingToDecide: vi.fn(),
  done: vi.fn(),
});

function Review({ o }: { o: SeedOffer }) {
  const review = useSeedReview({
    wire,
    onDone: o.done,
    freshOnly: o.fresh,
    asOf: null,
    onNothingToDecide: o.nothingToDecide,
  });
  return <SeedReview review={review} offer={o} say={sayOf(useTextLookup())} />;
}
const draw = (o: SeedOffer) =>
  render(
    <TextProvider locale="en" messages={screener as never} timeZone="UTC">
      <Review o={o} />
    </TextProvider>,
  );

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Escape from a composing input method", () => {
  it("leaves the field and the offer alone on keyCode 229, filter set or not", async () => {
    const o = offerSpy();
    draw(o);
    await settle();
    const box = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    fireEvent.change(box, { target: { value: "A" } });
    expect(fireEvent.keyDown(box, { key: "Escape", keyCode: 229, isComposing: false })).toBe(true);
    expect((box as HTMLInputElement).value).toBe("A");
    expect(o.later).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "" } });
    expect(fireEvent.keyDown(box, { key: "Escape", keyCode: 229, isComposing: false })).toBe(true);
    expect(o.later).not.toHaveBeenCalled();
  });

  it("still defers the review once on a plain Escape with the field empty", async () => {
    const o = offerSpy();
    draw(o);
    await settle();
    const box = screen.getByRole("textbox", { name: "Find someone by name, address or domain" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(o.later).toHaveBeenCalledTimes(1);
  });
});
