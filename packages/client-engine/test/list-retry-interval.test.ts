import { describe, expect, it, vi } from "vitest";
import type { AttachmentsOutcome } from "../src/engine/attachment-items.js";
import { watchWireFailedLists } from "../src/attachment-reask.js";

const HELD_ID = "letter-held";

/** A synchronous engine stand-in: one id held, drains driven by hand, both re-ask paths spied. */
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
  return { engine, engineReask, drain: () => { drains += 1; notify(); } };
}

const wireFailure: AttachmentsOutcome = {
  state: "failed", error: "offline", code: "network", retryable: true,
};
const stillLoading: AttachmentsOutcome = { state: "loading", retrying: true };

/** One outage: the list fails, and between the failures the request is still loading. */
const outage: AttachmentsOutcome[] = [
  wireFailure,
  { state: "loading" },
  wireFailure,
  { state: "loading" },
  wireFailure,
  { state: "loading" },
  wireFailure,
];

describe("attachment re-ask during a slow outage", () => {
  it("a loading list holds its counter, so the episode stops at three re-asks", () => {
    let outcome: AttachmentsOutcome = wireFailure;
    const { engine, drain } = fakeEngine(() => outcome);
    const reask = vi.fn();
    const stop = watchWireFailedLists(engine, () => [HELD_ID], (id) => reask(id));
    for (const next of outage) { outcome = next; drain(); }
    expect(reask).toHaveBeenCalledTimes(3);
    stop();
  });

  it("an answer resets the count, so one fresh failure asks once more", () => {
    let outcome: AttachmentsOutcome = wireFailure;
    const { engine, drain } = fakeEngine(() => outcome);
    const reask = vi.fn();
    const stop = watchWireFailedLists(engine, () => [HELD_ID], (id) => reask(id));
    for (const next of outage) { outcome = next; drain(); }
    expect(reask).toHaveBeenCalledTimes(3);

    outcome = { state: "ready", items: [] };
    drain();
    expect(reask).toHaveBeenCalledTimes(3);

    outcome = wireFailure;
    drain();
    expect(reask).toHaveBeenCalledTimes(4);
    expect(reask).toHaveBeenLastCalledWith(HELD_ID);
    stop();
  });

  it("keeps the counter through a loading flag that says it is retrying", () => {
    let outcome: AttachmentsOutcome = wireFailure;
    const { engine, drain } = fakeEngine(() => outcome);
    const reask = vi.fn();
    const stop = watchWireFailedLists(engine, () => [HELD_ID], (id) => reask(id));
    const sequence: AttachmentsOutcome[] = [
      wireFailure,
      wireFailure,
      stillLoading,
      { state: "loading" },
      wireFailure,
      { state: "loading" },
      wireFailure,
      wireFailure,
      wireFailure,
    ];
    for (const next of sequence) { outcome = next; drain(); }
    expect(reask).toHaveBeenCalledTimes(3);
    stop();
  });
});