/** @vitest-environment jsdom */
/**
 * HISTORY KEEPS YOUR TICKS WHILE YOU SCROLL: a ticked letter keeps its tick when its row is only
 * out of the drawn part of the list, the bar counts every ticked letter, and a press acts on all of
 * them. A letter the device's copy no longer holds loses its tick, and clearing lets every one go.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

/** Many letters, enough for History to draw only a part of the list at a time. */
const MANY: EngineMessage[] = Array.from({ length: 60 }, (_, at) =>
  letter(`l${at}`, {
    subject: `the letter number ${at}`,
    date: new Date(Date.UTC(2026, 10, 1 + (at % 28), 9)).toISOString(),
    arrivedAt: new Date(Date.UTC(2026, 10, 1 + (at % 28), 9)).toISOString(),
  }),
);

/* The frames the scroll handler waits on, flushed by hand so the scroll is a press, not a wait. */
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;

function flush(): void {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((cb) => cb(0));
  });
}

const rows = (): HTMLElement[] =>
  screen
    .getAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.parentElement!);

const circleOf = (row: HTMLElement): HTMLElement =>
  row.closest(".oh-row-slot")!.querySelector(".oh-selection-circle")!;

const foot = (): HTMLElement => document.querySelector<HTMLElement>(".pl-selection-foot")!;

/** What the bar says is picked: the number, or null while nothing was ever picked. */
function pickedCount(): number | null {
  const span = document.querySelector<HTMLElement>(".pl-list > span.oh-vh");
  const found = /^(\d+) selected$/.exec(span?.textContent?.trim() ?? "");
  return found === null ? null : Number(found[1]);
}

/** Carries the list to a place in it: the stubbed scroller, a scroll event, and the frame it lands on. */
function scrollTo(top: number): void {
  const el = document.querySelector<HTMLElement>(".pl-scroll")!;
  let now = 0;
  Object.defineProperty(el, "scrollTop", {
    get: () => now,
    set: (value: number) => {
      now = value;
    },
    configurable: true,
  });
  act(() => {
    el.scrollTop = top;
    el.dispatchEvent(new Event("scroll"));
  });
  flush();
}

beforeEach(() => {
  localStorage.clear();
  frames.clear();
  frameId = 0;
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frameId += 1;
    frames.set(frameId, cb);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("History keeps your ticks while you scroll", () => {
  it("keeps a tick whose row scrolls out of sight, counts it, and acts on it", async () => {
    const { mail } = listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(rows().length).toBeLessThan(MANY.length);
    const drawn = rows();
    const firstId = drawn[1]!.dataset.id!;
    fireEvent.click(circleOf(drawn[1]!));
    await waitFor(() => expect(pickedCount()).toBe(1));

    scrollTo(4000);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === firstId)).toBe(false));

    const secondId = rows()[0]!.dataset.id!;
    fireEvent.click(circleOf(rows()[0]!));
    await waitFor(() => expect(pickedCount()).toBe(2));

    fireEvent.click(within(foot()).getByRole("button", { name: "Read" }));
    await waitFor(() => {
      const marked = mail.mutations
        .filter((m) => (m as { kind?: string }).kind === "mark_seen")
        .flatMap((m) => (m as { messageIds?: string[] }).messageIds ?? []);
      expect(marked).toEqual(expect.arrayContaining([firstId, secondId]));
    });
  });

  it("a Shift press still reaches from the tick after scrolling away and back", async () => {
    listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(5));
    const ids = rows().map((row) => row.dataset.id!);
    fireEvent.click(circleOf(rows()[1]!));
    await waitFor(() => expect(pickedCount()).toBe(1));
    scrollTo(4000);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === ids[1])).toBe(false));
    scrollTo(0);
    await waitFor(() => expect(rows()[4]?.dataset.id).toBe(ids[4]));
    fireEvent.click(circleOf(rows()[4]!), { shiftKey: true });
    await waitFor(() => expect(pickedCount()).toBe(4));
  });

  it("lets go of a tick when the letter is deleted while its row is out of sight", async () => {
    const gone = new Set<string>();
    const seat = listSeat({
      letters: MANY,
      first: "#/history",
      engine: () => ({ messageIsGone: (id: string) => gone.has(id) }),
    });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const doomedId = rows()[1]!.dataset.id!;
    fireEvent.click(circleOf(rows()[1]!));
    await waitFor(() => expect(pickedCount()).toBe(1));

    scrollTo(4000);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === doomedId)).toBe(false));
    expect(pickedCount()).toBe(1);

    /* As another device's work would bring it. */
    gone.add(doomedId);
    act(() => seat.mail.patch(MANY[0]!.id, {}));
    flush();
    await waitFor(() => expect(pickedCount()).toBe(0));
  });

  it("Delete means the ticked letter, not the open one, when its row is out of sight", async () => {
    const { mail } = listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const tickedId = rows()[1]!.dataset.id!;
    fireEvent.click(circleOf(rows()[1]!));
    await waitFor(() => expect(pickedCount()).toBe(1));

    scrollTo(4000);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === tickedId)).toBe(false));
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(document.body, { key: "Delete" });
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    } finally {
      vi.useRealTimers();
    }
    const deleted = mail.mutations.filter((m) => (m as { kind?: string }).kind === "message_delete");
    expect(JSON.stringify(deleted)).toContain(`"${tickedId}"`);
    expect(deleted).toHaveLength(1);
  });

  it("clearing the selection lets go of every tick, in sight and out", async () => {
    listSeat({ letters: MANY, first: "#/history" });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const firstId = rows()[1]!.dataset.id!;
    fireEvent.click(circleOf(rows()[1]!));
    await waitFor(() => expect(pickedCount()).toBe(1));

    scrollTo(4000);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === firstId)).toBe(false));
    fireEvent.click(circleOf(rows()[0]!));
    await waitFor(() => expect(screen.queryByRole("button", { name: /clear the selection/ })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /clear the selection/ }));
    await waitFor(() => expect(pickedCount()).toBe(0));
    expect(screen.queryByRole("button", { name: /clear the selection/ })).toBeNull();

    scrollTo(0);
    await waitFor(() => expect(rows().some((row) => row.dataset.id === firstId)).toBe(true));
    expect(circleOf(rows().find((row) => row.dataset.id === firstId)!).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });
});
