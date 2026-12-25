import type { PressVerdict } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { reportFiling, type ReportContext } from "../../src/press/move-report.js";
import { reportMove } from "../../src/press/move-to-place.js";
import type { MoveContext } from "../../src/press/verb-context.js";

/** The four endings a press answers with, by the reading in the engine's verdict. */
const applied = (): PressVerdict => ({ kind: "applied" });
/** A wait where nobody has answered yet — the network is cut, the wish is kept. */
const waiting = (): PressVerdict => ({ kind: "queued", wait: "retry", holder: null });
/** A wait the server already answered with a failure and will be asked again. */
const answeredFailed = (): PressVerdict => ({ kind: "queued", wait: "retry", holder: null, failed: true });
const organizerWait = (): PressVerdict => ({ kind: "queued", wait: "organizer", holder: "the laptop" });
/** A newer press on the same letter answers in its place. */
const overtaken = (): PressVerdict => ({ kind: "silent" });
const refused = (): PressVerdict => ({ kind: "refused", refusal: undefined });

/** Counts ride the key, so a test can read which sentence was said and over what number. */
function context(): ReportContext {
  return {
    engine: {},
    press: {
      refusalCopy: { nobody: () => "nobody", named: () => "named", unknown: () => "unknown" },
      queuedSentence: (holder: string | null) => `waiting:${holder ?? "anyone"}`,
    },
    t: (key: string, args?: { count?: number }) => (args?.count !== undefined ? `${key}:${args.count}` : key),
    toast: vi.fn(),
  } as unknown as ReportContext;
}

it("a move without a connection says where the letter went, and offers Undo", async () => {
  const toastWithUndo = vi.fn();
  const toast = vi.fn();
  const cx = {
    engine: {},
    press: {
      toastWithUndo,
      routing: { retainMessages: vi.fn(), undo: vi.fn() },
      refusalCopy: { nobody: () => "nobody", named: () => "named", unknown: () => "unknown" },
    },
    toast,
    t: (key: string) => key,
  } as unknown as MoveContext;
  const signal = new AbortController().signal;
  reportMove(cx, {
    confirmed: (count: number) => `Moved ${count}`,
    retry: undefined,
    view: "screened",
    undone: "undone",
    mail: [{ kind: "move", messageId: "a", folder: "ohmail/News" }],
    inverses: [[]],
    answers: [Promise.resolve(waiting())],
    held: { subjects: new Map(), lost: false, requiresMove: false },
    reservation: {
      signal,
      ownsOffer: () => true,
      newest: () => false,
      claim: { asked: false },
      drop: vi.fn(),
    },
    deadline: Date.now() + 8000,
  });
  await vi.waitFor(() => expect(toastWithUndo).toHaveBeenCalled());
  expect(toastWithUndo.mock.calls[0]?.[0]).toBe("Moved 1");
  expect(toast, "a retry line beside the report is never said").not.toHaveBeenCalled();
});

it("three letters, one refused and two waiting: two are said as moved, one as refused", () => {
  const report = reportFiling(context(), "screened", [refused(), waiting(), waiting()], false);
  expect(report.sentence).toContain("ohbox.toastBulkMovedSenders:2");
  expect(report.sentence).toContain("ohbox.pressPartlyRefused:1");
  expect(report.sentence).not.toContain("pressPartlyRetrying");
});

it("a move another organizer carries out keeps its sentence", () => {
  const cx = context();
  const alone = reportFiling(cx, "screened", [organizerWait(), organizerWait()], false);
  expect(alone.sentence).toBe("waiting:the laptop");
  const mixed = reportFiling(cx, "screened", [refused(), organizerWait(), organizerWait()], false);
  expect(mixed.sentence).not.toContain("toastBulkMovedSenders");
  expect(mixed.sentence).toContain("ohbox.pressPartlyQueued:2");
  expect(mixed.sentence).toContain("ohbox.pressPartlyRefused:1");
});

/** The retry sentence stays only for a wait the server already answered — not for the network. */
it("a retry the server answered keeps its sentence and is not counted as moved", () => {
  const report = reportFiling(context(), "screened", [applied(), answeredFailed()], false);
  expect(report.sentence).toContain("ohbox.toastBulkMovedSenders:1");
  expect(report.sentence).toContain("ohbox.pressPartlyRetrying:1");
});

/** The senders' later mail follows only once the server has applied the move. */
it("a move only the network carries says nothing about later mail", () => {
  const cx = context();
  const confirm = (count: number) => `Moved ${count}`;
  const kept = reportFiling(cx, "screened", [waiting()], false, confirm, ["sender@example"]);
  expect(kept.sentence).toBe("Moved 1");
  expect(kept.line).toBeUndefined();
  const done = reportFiling(cx, "screened", [applied()], false, confirm, ["sender@example"]);
  expect(done.line).toContain("ohbox.toastMoveFuture");
});

it("one letter waiting and one overtaken by a newer press: only the one that moves is counted", () => {
  const report = reportFiling(context(), "screened", [waiting(), overtaken()], false, undefined, [], 2);
  expect(report.sentence).toContain("ohbox.toastBulkMovedSenders:1");
});
