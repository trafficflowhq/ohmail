import { describe, expect, it, vi } from "vitest";
import type { AttachmentsOutcome } from "../src/engine/attachment-items.js";
import { watchWireFailedLists } from "../src/attachment-reask.js";

const HELD_ID = "letter-held";

/** A synchronous engine stand-in: one id held, drains driven by hand, plus notices without a drain. */
function fakeEngine(outcome: () => AttachmentsOutcome) {
  let drains = 0;
  let notify: () => void = () => {};
  const engineReask = vi.fn(() => Promise.resolve<AttachmentsOutcome>({ state: "unavailable" }));
  const engine = {
    subscribe(listener: () => void) {
      notify = listener;
      return () => {};
    },
    drainsCompleted: () => drains,
    attachmentsOf: () => outcome(),
    reaskAttachments: engineReask,
  };
  return {
    engine,
    engineReask,
    drain: () => { drains += 1; notify(); },
    notify: () => notify(),
  };
}

const wireFailure: AttachmentsOutcome = {
  state: "failed", error: "offline", code: "network", retryable: true,
};

describe("a card that answers between syncs", () => {
  it("a notice without a drain forgets an answered card, so the next drain asks once more", () => {
    let outcome: AttachmentsOutcome = wireFailure;
    const { engine, drain, notify } = fakeEngine(() => outcome);
    const reask = vi.fn();
    const stop = watchWireFailedLists(engine, () => [HELD_ID], (id) => reask(id));
    drain();
    drain();
    drain();
    expect(reask).toHaveBeenCalledTimes(3);

    outcome = { state: "ready", items: [] };
    notify();
    outcome = { state: "loading" };
    notify();
    outcome = wireFailure;
    notify();
    expect(reask).toHaveBeenCalledTimes(3);

    drain();
    expect(reask).toHaveBeenCalledTimes(4);
    expect(reask).toHaveBeenLastCalledWith(HELD_ID);
    stop();
  });

  it("holds the count through notices with no ready, so the cap still stops at three", () => {
    let outcome: AttachmentsOutcome = wireFailure;
    const { engine, drain, notify } = fakeEngine(() => outcome);
    const reask = vi.fn();
    const stop = watchWireFailedLists(engine, () => [HELD_ID], (id) => reask(id));
    drain();
    outcome = { state: "loading", retrying: true };
    notify();
    outcome = wireFailure;
    notify();
    outcome = { state: "loading" };
    drain();
    outcome = wireFailure;
    drain();
    outcome = wireFailure;
    drain();
    outcome = wireFailure;
    drain();
    expect(reask).toHaveBeenCalledTimes(3);
    stop();
  });
});