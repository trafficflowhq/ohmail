import { afterEach, describe, expect, it, vi } from "vitest";
import { AttachmentsService, type AttachmentAdapter } from "../src/attachments-service.js";
import type { ServiceContext } from "../src/context.js";
import { ServiceError } from "../src/errors.js";

/**
 * A mailbox move during an attachment fetch: the locator is re-read on a poll within the
 * request's settle allowance. A wall-clock jump must not cut the allowance short or stretch
 * it — only the loop's own clock decides when the wait runs out.
 */

const svc = new AttachmentsService();
const EPOCH_MS = 1_700_000_000_000;
const OLD = { folder: "INBOX", ref: "1" };
const MOVED = { folder: "Work", ref: "2" };

type Chain = {
  select: () => Chain; from: () => Chain; innerJoin: () => Chain; where: () => Chain;
  limit: () => Promise<Array<Record<string, unknown>>>;
};

/**
 * A chain whose select, from, innerJoin and where return themselves. The first limit is the
 * attachment row; each later limit is the message's locator — the old one through poll number
 * `moveAt`, the new one from there on. The wall-clock jump arms at the first locator poll,
 * the way an organizer's move lands mid-wait.
 */
function makeCtx(moveAt: number, clock: { jump: number; pending: number }): ServiceContext {
  let limits = 0;
  const chain: Chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => {
      limits += 1;
      if (limits === 1) {
        return Promise.resolve([{
          id: "file", messageId: "letter", mailboxId: "box", nativeLocator: OLD,
          filename: "a.pdf", contentType: "application/pdf", sizeBytes: 1, partId: "2", contentSha256: null,
        }]);
      }
      clock.jump = clock.pending;
      return Promise.resolve([{ locator: limits <= moveAt ? OLD : MOVED }]);
    },
  };
  return { accountId: "acct", db: chain } as unknown as ServiceContext;
}

function makeAdapter(calls: { count: number }): AttachmentAdapter {
  return {
    fetchPart: async (locator) => {
      calls.count += 1;
      if (locator.folder === OLD.folder) throw Object.assign(new Error("gone"), { code: "EMSGGONE" });
      return { filename: "a.pdf", contentType: "application/pdf", body: Uint8Array.of(7) };
    },
    close: async () => {},
  };
}

type Outcome = { bytes: number } | { code: string };
async function run(moveAt: number, jumpMs: number): Promise<{ outcome: Outcome; calls: number }> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const clock = { jump: 0, pending: jumpMs };
  vi.spyOn(Date, "now").mockImplementation(() => EPOCH_MS + performance.now() + clock.jump);
  const calls = { count: 0 };
  // Both handlers land before the clock moves, so a refusal is an outcome, not an unhandled throw.
  const pending = svc
    .fetchBytes(makeCtx(moveAt, clock), "file", { openAdapter: async () => makeAdapter(calls) })
    .then(
      (fetched): Outcome => ({ bytes: fetched.body[0] }),
      (err: unknown): Outcome => ({ code: (err as ServiceError).code }),
    );
  await vi.advanceTimersByTimeAsync(1800);
  return { outcome: await pending, calls: calls.count };
}

describe("a mailbox move found while polling the locator", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("serves the moved part when the wall clock jumps an hour ahead", async () => {
    const { outcome, calls } = await run(2, 3_600_000);
    expect(outcome).toEqual({ bytes: 7 });
    expect(calls).toBe(2);
  });

  it("serves the moved part when the wall clock holds still", async () => {
    const { outcome, calls } = await run(2, 0);
    expect(outcome).toEqual({ bytes: 7 });
    expect(calls).toBe(2);
  });

  it("gives up inside the allowance when the wall clock jumps an hour back", async () => {
    const { outcome, calls } = await run(18, -3_600_000);
    expect(outcome).toEqual({ code: "not_found" });
    expect(calls).toBe(1);
  });
});