/**
 * A read that arrives already expired must not let the abandoned operation's late error escape:
 * retiring the connection can reject the operation the driver is still running, and nothing has
 * attached a handler to it yet.
 */
import { describe, expect, it, vi } from "vitest";

import { ImapBoundExceeded, ImapDeadline } from "../../src/adapters/imap-bounds.js";

describe("a timed-out mailbox read", () => {
  it("observes the abandoned operation before retiring", async () => {
    let clock = 0;
    const now = (): number => clock;
    const deadline = ImapDeadline.in(10, "read_deadline", now);
    clock = 11; // elapsed past the budget before the race begins

    let rejectOp: (reason: Error) => void = () => undefined;
    const op = new Promise<void>((_resolve, reject) => {
      rejectOp = reject;
    });
    const thenSpy = vi.spyOn(op, "then");

    let abandonSawHandler = false;
    let abandonReason: ImapBoundExceeded | undefined;
    let thrown: unknown;
    try {
      await deadline.race(op, "Work", (because) => {
        // Retiring happens HERE — by then race must already have a handler on op, or the
        // rejection below escapes as a second unhandled error.
        abandonSawHandler = thenSpy.mock.calls.some(([, second]) => typeof second === "function");
        abandonReason = because;
        rejectOp(new Error("closed"));
      });
    } catch (err) {
      thrown = err;
    } finally {
      // Consume the late rejection even on the red run, before any assertion can leak it.
      void op.catch(() => undefined);
    }

    expect(thrown).toBeInstanceOf(ImapBoundExceeded);
    expect(abandonSawHandler).toBe(true);
    expect(abandonReason).toBe(thrown);
    expect((thrown as ImapBoundExceeded).bound).toBe("read_deadline");
    expect((thrown as ImapBoundExceeded).observed).toBe(11);
    expect(thenSpy).toHaveBeenCalled();
  });

  it("leaves an in-budget read to the driver's own error", async () => {
    let clock = 0;
    const deadline = ImapDeadline.in(10, "read_deadline", () => clock);
    const driverError = new Error("the server said no");
    let retirements = 0;
    let thrown: unknown;
    try {
      await deadline.race(Promise.reject(driverError), "Work", () => {
        retirements += 1;
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBe(driverError);
    expect(retirements).toBe(0);
  });
});