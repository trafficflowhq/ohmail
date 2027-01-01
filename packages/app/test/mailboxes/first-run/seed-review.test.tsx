/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSeedOffer, type SeedOffer } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import {
  useSeedReview,
  type SeedReviewWireLike,
} from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import { SeedReview } from "../../../src/mailboxes/first-run/SeedReview.js";
import { sayOf } from "../../../src/mailboxes/first-run/words.js";
import { TextProvider, useTextLookup } from "../../../src/text/index.js";
import screener from "../../../messages/screener.en.json" with { type: "json" };
import mailboxesEn from "../../../messages/mailboxes.en.json" with { type: "json" };

/**
 * THE SENT-MAIL REVIEW as the stage draws it, over a wire double: everyone starts ticked but whoever is decided, a
 * press sends the ticked with a key of its own, a refused press keeps every tick; and the offer's "Not now" is kept for
 * the scope it was handed and no other.
 */
const S = screener.seed;
/** The failed review's page asks in the mailboxes place's words: "Try again". */
const WORDS = { ...screener, mailboxes: mailboxesEn.mailboxes } as never;
const settle = (): Promise<void> => act(async () => {});
const REVIEW = {
  candidates: [
    {
      address: "ada@lichtgrat.example",
      name: "Ada",
      messages: 4,
      lastWrittenAt: null,
      alreadyDecided: false,
    },
    { address: "bo@lichtgrat.example", name: null, messages: 1, lastWrittenAt: null, alreadyDecided: true },
    { address: "cy@lichtgrat.example", name: "Cy", messages: 2, lastWrittenAt: null, alreadyDecided: false },
  ],
  excluded: [{ address: "noreply@lichtgrat.example", reason: "robot-recipient" }],
  scannedMessages: 30,
  truncated: false,
};
const offer = (over: Partial<SeedOffer> = {}): SeedOffer => ({
  owed: true,
  reopened: false,
  fresh: false,
  reopen: vi.fn(),
  later: vi.fn(),
  nothingToDecide: vi.fn(),
  done: vi.fn(),
  ...over,
});
/* The review read as the mail ground reads it (`first-run-owed.ts`), drawn by the stage's step. */
function Review(p: { wire: SeedReviewWireLike; offer: SeedOffer; asOf?: string | null }) {
  const review = useSeedReview({
    wire: p.wire,
    onDone: p.offer.done,
    freshOnly: p.offer.fresh,
    asOf: p.asOf ?? null,
    ...(p.offer.reopened ? {} : { onNothingToDecide: p.offer.nothingToDecide }),
  });
  return <SeedReview review={review} offer={p.offer} say={sayOf(useTextLookup())} />;
}
const draw = (wire: SeedReviewWireLike, o: SeedOffer) =>
  render(
    <TextProvider locale="en" messages={screener as never} timeZone="UTC">
      <Review wire={wire} offer={o} />
    </TextProvider>,
  );
const ticks = (): boolean[] =>
  screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-checked") === "true");
const find = () => screen.getByRole("textbox", { name: "Find someone by name, address or domain" });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("the review", () => {
  it("starts everyone ticked but whoever is decided, and a press sends the ticked with a key of its own", async () => {
    const confirm = vi.fn(async () => ({}));
    const o = offer();
    draw({ read: async () => REVIEW, confirm }, o);
    await settle();
    expect(ticks()).toEqual([true, false, true]);
    fireEvent.click(screen.getAllByRole("checkbox")[2]!);
    fireEvent.click(screen.getByRole("button", { name: /Let 1/ }));
    await settle();
    expect(confirm.mock.calls).toEqual([
      [["ada@lichtgrat.example"], { idempotencyKey: expect.any(String), signal: expect.any(AbortSignal) }],
    ]);
    expect(o.done).toHaveBeenCalledTimes(1);
  });

  it("defers a long review with Escape from Find", async () => {
    const confirm = vi.fn();
    const o = offer();
    const candidates = Array.from({ length: 103 }, (_, index) => ({
      ...REVIEW.candidates[0]!,
      address: `contact-${index}@example.test`,
    }));
    draw({ read: async () => ({ ...REVIEW, candidates }), confirm }, o);
    await settle();

    find().focus();
    fireEvent.keyDown(find(), { key: "Escape" });

    expect(o.later).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the review open while a confirmation is in progress", async () => {
    let finish: (() => void) | undefined;
    const confirm = vi.fn(
      () =>
        new Promise<object>((resolve) => {
          finish = () => resolve({});
        }),
    );
    const o = offer();
    draw({ read: async () => REVIEW, confirm }, o);
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /Let 2/ }));
    fireEvent.keyDown(find(), { key: "Escape" });

    expect(o.later).not.toHaveBeenCalled();
    await act(async () => {
      finish?.();
    });
    expect(o.done).toHaveBeenCalledTimes(1);
  });

  it("a refused press keeps every tick, shows a localised error, and the retry is a new press", async () => {
    const said = "The rules could not be written.";
    const confirm = vi
      .fn()
      .mockRejectedValueOnce({ status: 500, code: "internal", message: said, details: {} })
      .mockResolvedValueOnce({});
    draw({ read: async () => REVIEW, confirm }, offer());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Let 2/ }));
    await settle();
    expect(screen.queryByText(said)).toBeNull();
    expect(screen.getByText(S.errorGeneric)).toBeTruthy();
    expect(ticks()).toEqual([true, false, true]);
    fireEvent.click(screen.getByRole("button", { name: /Let 2/ }));
    await settle();
    const [first, second] = confirm.mock.calls as [string[], { idempotencyKey: string }][];
    expect(second![0]).toEqual(first![0]);
    expect(second![1].idempotencyKey).not.toBe(first![1].idempotencyKey);
  });

  it("shows a connection error when the review cannot reach the server", async () => {
    const detail = "Private connection detail";
    draw(
      {
        read: async () => {
          throw { status: 0, message: detail };
        },
        confirm: vi.fn(),
      },
      offer(),
    );
    await settle();
    expect(screen.queryByText(detail)).toBeNull();
    expect(screen.getByText("The review could not reach the server.")).toBeTruthy();
  });

  it("with nobody to decide about, an offer hands the stage back; opened from Settings, it says so", async () => {
    const decided = { ...REVIEW, candidates: REVIEW.candidates.map((c) => ({ ...c, alreadyDecided: true })) };
    const o = offer();
    draw({ read: async () => decided, confirm: vi.fn() }, o);
    await settle();
    expect(o.nothingToDecide).toHaveBeenCalledTimes(1);
    cleanup();
    const reopened = draw({ read: async () => decided, confirm: vi.fn() }, offer({ reopened: true }));
    await settle();
    const sentence = S.nothingToDecide.replace(/\.$/, "");
    expect(reopened.container.textContent?.split(sentence)).toHaveLength(2);
  });
});

/**
 * THE FAILED READ CAN BE ASKED AGAIN: the page shows the review's people by a press, "Try again", beside "Not now".
 * The press re-reads the same wire; an answer of an earlier read is dropped as always.
 */
describe("the first-day review whose read failed", () => {
  /** These cases draw in the mailboxes place's words too: the page asks "Try again" there. */
  const drawAsking = (wire: SeedReviewWireLike, o: SeedOffer) =>
    render(
      <TextProvider locale="en" messages={WORDS} timeZone="UTC">
        <Review wire={wire} offer={o} />
      </TextProvider>,
    );

  it("asks again, and the answer shows the list with everyone ticked but whoever is decided", async () => {
    const read = vi.fn().mockRejectedValueOnce({ status: 0 }).mockResolvedValueOnce(REVIEW);
    drawAsking({ read, confirm: vi.fn() }, offer());
    await settle();
    expect(screen.getByText(S.errorConnection)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(ticks()).toEqual([true, false, true]);
  });

  it("a second failure shows the page again with both presses, and a third press reads again", async () => {
    const read = vi.fn().mockRejectedValue({ status: 0 });
    drawAsking({ read, confirm: vi.fn() }, offer());
    await settle();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText(S.errorConnection)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getByText(S.errorConnection)).toBeTruthy();
  });

  it("a second press while one ask is already made reads nothing more", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce({ status: 0 })
      .mockImplementation(() => new Promise<unknown>(() => {}));
    const wire: SeedReviewWireLike = { read, confirm: vi.fn() };
    const o = offer();
    const { result } = renderHook(() => useSeedReview({ wire, onDone: o.done, asOf: null }));
    await settle();
    expect(result.current.phase.at).toBe("unavailable");
    act(() => result.current.again());
    // The page stands while it asks, so it can still be left.
    expect(result.current.phase).toMatchObject({ at: "unavailable", asking: true });
    act(() => result.current.again());
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("the page can be left while it asks again, and the people who come get none of its keys", async () => {
    let answer: (review: unknown) => void = () => {};
    const read = vi
      .fn()
      .mockRejectedValueOnce({ status: 0 })
      .mockImplementationOnce(() => new Promise<unknown>((resolve) => (answer = resolve)));
    const confirm = vi.fn();
    const o = offer();
    drawAsking({ read, confirm }, o);
    await settle();
    const again = screen.getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);
    await settle();
    expect(document.activeElement).toBe(again);
    fireEvent.keyDown(again, { key: "Escape" });
    expect(o.later).toHaveBeenCalledTimes(1);
    answer(REVIEW);
    await settle();
    expect(ticks()).toEqual([true, false, true]);
    expect(again.isConnected).toBe(false);
    expect(document.activeElement?.closest("button")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("Not now on that page is the offer's, as it is today", async () => {
    const o = offer();
    drawAsking({ read: vi.fn().mockRejectedValue({ status: 0 }), confirm: vi.fn() }, o);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(o.later).toHaveBeenCalledTimes(1);
  });
});

/**
 * OFFERED AGAIN AFTER ITS ANSWER, for sent mail that arrived since (a mailbox connected later): the review is about the
 * people that mail revealed and nobody else. Whoever was shown before is not in it, so the press cannot send them.
 */
describe("the review, offered again for a mailbox's sent mail that arrived later", () => {
  const LATER = {
    ...REVIEW,
    candidates: [
      { ...REVIEW.candidates[0]!, fresh: false },
      { ...REVIEW.candidates[1]!, fresh: false },
      { ...REVIEW.candidates[2]!, fresh: true },
      {
        address: "dee@second.example",
        name: "Dee",
        messages: 3,
        lastWrittenAt: null,
        alreadyDecided: false,
        fresh: true,
      },
      {
        address: "eli@second.example",
        name: null,
        messages: 1,
        lastWrittenAt: null,
        alreadyDecided: true,
        fresh: true,
      },
    ],
  };

  it("shows only the people not asked about yet, says so, and a press sends them alone", async () => {
    const confirm = vi.fn(async () => ({}));
    const o = offer({ fresh: true });
    draw({ read: async () => LATER, confirm }, o);
    await settle();
    expect(ticks()).toEqual([true, true]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("2 more people you wrote to");
    expect(screen.getByText(S.summary)).toBeTruthy();
    expect(screen.queryByText("Ada")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Let 2/ }));
    await settle();
    expect(confirm.mock.calls).toEqual([
      [
        ["cy@lichtgrat.example", "dee@second.example"],
        { idempotencyKey: expect.any(String), signal: expect.any(AbortSignal) },
      ],
    ]);
  });

  it("with nobody new it hands the stage back and draws nothing", async () => {
    const o = offer({ fresh: true });
    const nobodyNew = { ...LATER, candidates: LATER.candidates.map((c) => ({ ...c, fresh: false })) };
    const { container } = draw({ read: async () => nobodyNew, confirm: vi.fn() }, o);
    await settle();
    expect(o.nothingToDecide).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[role=checkbox]")).toBeNull();
  });

  it("an answer that does not say who is new (an older server) shows nobody", async () => {
    const o = offer({ fresh: true });
    draw({ read: async () => REVIEW, confirm: vi.fn() }, o);
    await settle();
    expect(o.nothingToDecide).toHaveBeenCalledTimes(1);
  });

  it("opened from Settings it shows everybody", async () => {
    draw({ read: async () => LATER, confirm: vi.fn() }, offer({ reopened: true }));
    await settle();
    expect(ticks()).toEqual([true, false, true, true, false]);
  });
});

/**
 * THE ANSWER IS ABOUT THE LIST THAT WAS SHOWN. The press hands back when that list was read, so sent mail that arrives
 * afterwards is asked about again; and sent mail that arrives while the review stands is read in, with every tick the
 * person took off left off.
 */
describe("the review and sent mail that arrives while it stands", () => {
  const READ_AT = "2026-09-25T09:00:00.000Z";

  it("the press hands back when its list was read", async () => {
    const confirm = vi.fn(async () => ({}));
    draw({ read: async () => ({ ...REVIEW, readAt: READ_AT }), confirm }, offer());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Let 2/ }));
    await settle();
    expect(confirm.mock.calls).toEqual([
      [
        ["ada@lichtgrat.example", "cy@lichtgrat.example"],
        { idempotencyKey: expect.any(String), reviewedAt: READ_AT, signal: expect.any(AbortSignal) },
      ],
    ]);
  });

  it("a read made again that fails keeps the list and its ticks; only a first one says it could not be read", async () => {
    const answers = [REVIEW, new Error("busy"), "nonsense", REVIEW];
    const wire = {
      read: vi.fn(async () => {
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      }),
      confirm: vi.fn(async () => ({})),
    };
    const o = offer();
    const at = (asOf: string) => (
      <TextProvider locale="en" messages={screener as never} timeZone="UTC">
        <Review wire={wire} offer={o} asOf={asOf} />
      </TextProvider>
    );
    const view = render(at("one"));
    await settle();
    fireEvent.click(screen.getAllByRole("checkbox")[2]!);
    for (const next of ["two", "three", "four"]) {
      view.rerender(at(next));
      await settle();
      expect(ticks(), next).toEqual([true, false, false]);
    }
    expect(wire.read).toHaveBeenCalledTimes(4);
  });

  it("a mailbox whose sent mail arrives is read in, and a tick taken off stays off", async () => {
    const dee = {
      address: "dee@second.example",
      name: "Dee",
      messages: 3,
      lastWrittenAt: null,
      alreadyDecided: false,
    };
    const read = vi
      .fn()
      .mockResolvedValueOnce(REVIEW)
      .mockResolvedValueOnce({ ...REVIEW, candidates: [...REVIEW.candidates, dee] });
    const wire = { read, confirm: vi.fn(async () => ({})) };
    const o = offer();
    const words = (asOf: string | null) => (
      <TextProvider locale="en" messages={screener as never} timeZone="UTC">
        <Review wire={wire} offer={o} asOf={asOf} />
      </TextProvider>
    );
    const view = render(words(null));
    await settle();
    fireEvent.click(screen.getAllByRole("checkbox")[2]!);
    expect(ticks()).toEqual([true, false, false]);
    view.rerender(words("2026-09-27T10:00:00.000Z"));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(ticks(), "the list was not read again, or a tick came back").toEqual([true, false, false, true]);
  });
});

describe("the seed offer's Not now is the scope's own", () => {
  const input = { demo: false, known: true, supported: true, seedConfirmedAt: null, hasMailbox: true };

  it("is kept under the handed scope, and another scope's answer never applies", async () => {
    const a = renderHook(() => useSeedOffer({ ...input, scope: "acct-a" }));
    expect(a.result.current.owed).toBe(true);
    act(() => a.result.current.later());
    expect(a.result.current.owed).toBe(false);
    expect(localStorage.getItem("ohmail.ui.seed.notNow.acct-a")).toBe("1");
    const b = renderHook(() => useSeedOffer({ ...input, scope: "acct-b" }));
    await settle();
    expect(b.result.current.owed).toBe(true);
    const again = renderHook(() => useSeedOffer({ ...input, scope: "acct-a" }));
    await settle();
    expect(again.result.current.owed).toBe(false);
  });

  it("is owed only for a known, supported account with a mailbox, never on the demo", () => {
    for (const over of [{ demo: true }, { known: false }, { supported: false }, { hasMailbox: null }]) {
      const h = renderHook(() => useSeedOffer({ ...input, ...over, scope: "acct-c" }));
      expect(h.result.current.owed).toBe(false);
    }
  });
});
