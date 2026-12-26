/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailboxFacts } from "../../src/mail-state/mail-state.js";
import {
  SENDER_NAME_WAIT_MS,
  useSenderNames,
  type AnswerSenderName,
} from "../../src/writing/sender-names.js";

/** The one question about a mailbox's sender name, over a roster read again after each answer. */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const OWN = "Mila Brunner";
const row = (over: Partial<MailboxFacts>): MailboxFacts =>
  ({ id: "mb1", address: "hello@milabrunner.example", displayName: null, ...over }) as MailboxFacts;
const open = row({ senderNameOffer: OWN });
const draw = (send: AnswerSenderName, refresh: () => Promise<void> = async () => undefined) =>
  renderHook(({ facts }) => useSenderNames(facts, send, refresh), { initialProps: { facts: [open] } });

describe("the question about a mailbox's sender name", () => {
  it("offers nothing for a mailbox with a name, one nobody is asked about, and while no roster is seen", () => {
    const { result, rerender } = draw(vi.fn());
    expect(result.current.offer("mb1")).toBe(OWN);
    expect(result.current.offer("another")).toBeNull();
    rerender({ facts: [row({ displayName: "Praxis", senderNameOffer: OWN })] });
    expect(result.current.offer("mb1")).toBeNull();
    rerender({ facts: [row({})] });
    expect(result.current.offer("mb1")).toBeNull();
    rerender({ facts: null as never });
    expect(result.current.offer("mb1")).toBeNull();
  });

  it("sends one answer however often it is pressed, and none after it landed", async () => {
    const send = vi.fn<AnswerSenderName>(async (_id, use) => ({
      ok: true,
      value: { displayName: use ? OWN : null },
    }));
    const refresh = vi.fn(async () => undefined);
    const { result } = draw(send, refresh);
    await act(async () => {
      result.current.answer("mb1", true);
      result.current.answer("mb1", false);
    });
    await act(async () => result.current.answer("mb1", false));
    expect(send.mock.calls).toEqual([["mb1", true]]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(result.current.offer("mb1")).toBeNull();
  });

  it("shows the name taken until the roster was read again, and from then on the roster's own word", async () => {
    const { result, rerender } = draw(async (_id, use) => ({
      ok: true,
      value: { displayName: use ? OWN : null },
    }));
    await act(async () => result.current.answer("mb1", true));
    expect(result.current.shown("mb1")).toBe(OWN);
    // Taken off again in Settings: no name stands on the mailbox, and none is claimed here.
    rerender({ facts: [row({ displayName: null })] });
    expect(result.current.shown("mb1")).toBeNull();
    expect(result.current.offer("mb1")).toBeNull();
  });

  it("takes the server's word where another device answered first", async () => {
    const { result } = draw(async () => ({ ok: true, value: { displayName: "Praxis Brunner" } }));
    await act(async () => result.current.answer("mb1", false));
    expect(result.current.decided("mb1")).toBe("Praxis Brunner");
    expect(result.current.shown("mb1")).toBe("Praxis Brunner");
  });

  it("a wire that throws is an answer that did not land, and the roster is read for a new offer", async () => {
    const refresh = vi.fn(async () => undefined);
    const { result, rerender } = draw(async () => Promise.reject(new Error("offline")), refresh);
    await act(async () => result.current.answer("mb1", true));
    expect([result.current.failed("mb1"), result.current.saving("mb1")]).toEqual([true, undefined]);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ facts: [row({ senderNameOffer: "Mila Roth" })] });
    expect(result.current.offer("mb1")).toBe("Mila Roth");
  });

  it("an answer nobody heard holds until the mailbox was read again, and what the reading says is on screen", async () => {
    vi.useFakeTimers();
    let read!: () => void;
    const refresh = vi.fn(() => new Promise<void>((resolve) => (read = resolve)));
    const { result, rerender } = draw(() => new Promise(() => undefined), refresh);
    act(() => result.current.answer("mb1", true));
    await act(async () => void vi.advanceTimersByTime(SENDER_NAME_WAIT_MS));
    // Out of time, and nobody knows what the account kept: not said to have failed, and nothing goes yet.
    expect(refresh).toHaveBeenCalledTimes(1);
    expect([result.current.saving("mb1"), result.current.failed("mb1")]).toEqual([true, false]);
    rerender({ facts: [row({ displayName: OWN })] });
    await act(async () => read());
    expect(result.current.saving("mb1")).toBeUndefined();
    expect([result.current.offer("mb1"), result.current.shown("mb1")]).toEqual([null, OWN]);
  });

  it("where the reading does not come either, the wait ends all the same", async () => {
    vi.useFakeTimers();
    const { result } = draw(
      () => new Promise(() => undefined),
      () => new Promise(() => undefined),
    );
    act(() => result.current.answer("mb1", true));
    await act(async () => void vi.advanceTimersByTime(SENDER_NAME_WAIT_MS));
    await act(async () => void vi.advanceTimersByTime(SENDER_NAME_WAIT_MS));
    expect([result.current.saving("mb1"), result.current.failed("mb1")]).toEqual([undefined, true]);
  });

  it("says no name of a mailbox it cannot see", () => {
    const { result } = draw(vi.fn());
    expect([result.current.shown("mb1"), result.current.shown("another")]).toEqual([null, undefined]);
  });
});
