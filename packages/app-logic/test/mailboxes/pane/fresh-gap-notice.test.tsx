/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { gapOffers } from "../../../src/mail-state/mail-state.js";
import { useGapNotices } from "../../../src/mailboxes/pane/notices.js";

type Facts = Parameters<typeof gapOffers>[0];

function factsFor(gapAlpha: number | null): Facts {
  return [
    {
      id: "alpha",
      address: "alpha@example.org",
      status: "connected",
      organizerRole: "organizer",
      gapLetters: gapAlpha,
    },
  ] as unknown as Facts;
}

function gatesFor() {
  const gates = new Map<string, { settle(): void; fail(err: unknown): void }>();
  const answer = vi.fn((mailboxId: string) => {
    return new Promise<unknown>((resolve, reject) => {
      gates.set(mailboxId, { settle: () => resolve(undefined), fail: reject });
    });
  });
  return { gates, answer };
}

afterEach(cleanup);

it("keeps a fresh mailbox's offer when the old answer settles after the retirement", async () => {
  const refresh = vi.fn();
  const { gates, answer } = gatesFor();
  const { result, rerender } = renderHook(
    ({ gapAlpha }) => useGapNotices({ facts: factsFor(gapAlpha), answer, refresh }),
    { initialProps: { gapAlpha: 3 as number | null } },
  );
  await act(async () => {
    result.current.find((n) => n.id === "alpha")!.acts[0]!.press();
  });
  rerender({ gapAlpha: null });
  rerender({ gapAlpha: 3 });
  await act(async () => {
    gates.get("alpha")!.settle();
  });
  expect(result.current.map((n) => n.id)).toEqual(["alpha"]);
  expect(result.current[0]!.line).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("holds a late refusal off a fresh offer, but shows gapChanged when the counts truly moved", async () => {
  const refresh = vi.fn();
  const { gates, answer } = gatesFor();
  const { result, rerender } = renderHook(
    ({ gapAlpha }) => useGapNotices({ facts: factsFor(gapAlpha), answer, refresh }),
    { initialProps: { gapAlpha: 3 as number | null } },
  );
  await act(async () => {
    result.current.find((n) => n.id === "alpha")!.acts[0]!.press();
  });
  rerender({ gapAlpha: null });
  rerender({ gapAlpha: 3 });
  await act(async () => {
    gates.get("alpha")!.fail({ status: 409 });
  });
  expect(result.current.map((n) => n.id)).toEqual(["alpha"]);
  expect(result.current[0]!.line).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);

  /* Control: the numbers really moved while the act was pending, so the refusal is the word. */
  await act(async () => {
    result.current.find((n) => n.id === "alpha")!.acts[0]!.press();
  });
  rerender({ gapAlpha: 4 });
  await act(async () => {
    gates.get("alpha")!.fail({ status: 409 });
  });
  expect(result.current[0]!.line).toEqual({ key: "gapChanged" });
  expect(refresh).toHaveBeenCalledTimes(2);
});
