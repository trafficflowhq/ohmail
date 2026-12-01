import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { acquireLeasePermit, readMailboxLease } from "../src/lease.js";
import { makeLeaseIo } from "@trafficflow/core/adapters/organizer-lease";
import { resetMetaMemos } from "../../core/src/adapters/meta-memo.js";
import { memoryImapServer } from "../../core/test/adapters/_metaworld.js";
import { FakeMetaFolder } from "./_fakeadapter.js";
import { PermitClock } from "./_permit-clock.js";

/**
 * A PERMIT'S AGE IS ONE READING OF TWO CLOCKS. The receipt was aged by the
 * wall clock alone, so a clock set back extended it by the whole step. `permitAge()` is the larger
 * of the wall and monotonic deltas: the monotonic one carries a step back, the wall one a suspend
 * (which CLOCK_MONOTONIC does not count), and a step forward only expires the receipt early.
 * Mutations watched red: the age as the wall delta alone, and as the monotonic delta alone.
 */

const selfOf = () => ({ installId: "ohmail-cloud:test", kind: "cloud" as const, displayName: "ohmail Cloud", lastNonce: null });
const REQUIRED = { mailboxId: "m-1", hasRequestKey: false } as const;
const adapterOf = (meta: FakeMetaFolder): MailboxAdapter => ({ leaseIo: () => meta }) as unknown as MailboxAdapter;
const TEN_MINUTES = 10 * 60 * 1000;

async function permitOn(clock: PermitClock) {
  return acquireLeasePermit({ adapter: adapterOf(new FakeMetaFolder()), self: selfOf(), ...REQUIRED, ...clock.pair, ttlMs: 60_000 });
}

describe("the permit's age: one reading, two clocks", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("a wall clock set back ten minutes does not extend the receipt past its TTL", async () => {
    const clock = new PermitClock(10_000_000);
    const permit = await permitOn(clock);
    clock.stepWall(-TEN_MINUTES);
    clock.advance(61_000);
    await permit.check();
    expect(permit.reads, "61 s of real time passed; the receipt is past its TTL").toBe(2);
  });

  it("…nor keeps the write door open past the window a peer reads the claim fresh in", async () => {
    const clock = new PermitClock(10_000_000);
    const permit = await permitOn(clock);
    clock.stepWall(-TEN_MINUTES);
    clock.advance(460_000);
    expect(permit.standing(), "460 s passed; the held window is 450 s").toBe("stale");
  });

  it("a suspend — the wall moves, the monotonic clock does not — still ages the receipt", async () => {
    const clock = new PermitClock(10_000_000);
    const permit = await permitOn(clock);
    clock.stepWall(460_000);
    expect(permit.standing()).toBe("stale");
  });

  it("a wall clock set forward only expires the receipt early: one extra gate run", async () => {
    const clock = new PermitClock(10_000_000);
    const permit = await permitOn(clock);
    clock.stepWall(61_000);
    await permit.check();
    expect(permit.reads).toBe(2);
  });

  it("an adopted look is aged from its own instant, on the monotonic clock too", async () => {
    const clock = new PermitClock(10_000_000);
    const meta = new FakeMetaFolder();
    const outcome = await readMailboxLease({ adapter: adapterOf(meta), self: selfOf(), ...REQUIRED, now: clock.now(), onNonceMinted: () => undefined });
    if (!outcome.organize) throw new Error("an empty folder organizes");
    const at = clock.now();
    clock.advance(30_000);
    const permit = await acquireLeasePermit({
      adapter: adapterOf(meta), self: selfOf(), ...REQUIRED, ...clock.pair, ttlMs: 60_000, adopt: { outcome, at },
    });
    clock.stepWall(-TEN_MINUTES);
    clock.advance(31_000);
    await permit.check();
    expect(permit.reads, "61 s since the adopted look, 31 s since this call").toBe(2);
  });

  it("refuses one clock without the other", async () => {
    const clock = new PermitClock(10_000_000);
    await expect(acquireLeasePermit({
      adapter: adapterOf(new FakeMetaFolder()), self: selfOf(), ...REQUIRED, now: clock.now,
    } as unknown as Parameters<typeof acquireLeasePermit>[0])).rejects.toThrow(/one pair/);
  });

  it("refuses a runtime with no monotonic clock rather than aging by the wall alone", async () => {
    vi.stubGlobal("performance", undefined);
    await expect(acquireLeasePermit({ adapter: adapterOf(new FakeMetaFolder()), self: selfOf(), ...REQUIRED }))
      .rejects.toThrow(/performance\.now/);
  });

  it("POSITIVE CONTROL — neither clock supplied: the real pair, and the permit is granted", async () => {
    const permit = await acquireLeasePermit({ adapter: adapterOf(new FakeMetaFolder()), self: selfOf(), ...REQUIRED });
    expect(permit.reads).toBe(1);
    expect(permit.standing()).toBe("held");
  });
});

/**
 * A GATE HOLDS A YOUNG CLAIM INSTEAD OF RENEWING IT, so the look's instant is no longer the claim's
 * heartbeat: the receipt adds how long the claim had stood. Over the product's own io on an
 * in-process server. Mutation watched red: `standing()` without the claim's age.
 */
describe("the permit's age counts the claim a gate held", () => {
  const META = "INBOX.ohmail._meta";

  async function organizing() {
    resetMetaMemos();
    const server = memoryImapServer({ prefix: "INBOX.", folders: ["INBOX.ohmail", META] });
    const adapter = {
      leaseIo: (id: { installId: string; mailboxId: string }) => makeLeaseIo(server, (c: string) => c.replace(/\//g, "."), id),
    } as unknown as MailboxAdapter;
    const clock = new PermitClock(Date.parse("2026-12-01T10:00:00.000Z"));
    const permit = await acquireLeasePermit({ adapter, self: selfOf(), ...REQUIRED, ...clock.pair, ttlMs: 60_000 });
    const appends = (): number => server.log.filter((l) => l === `append ${META}`).length;
    return { clock, permit, appends, claims: (): number => server.tree.get(META)!.messages.length };
  }

  it("a claim 61 s old is held at the next look: read, not written", async () => {
    const { clock, permit, appends, claims } = await organizing();
    clock.advance(61_000);
    await permit.check();
    expect(appends(), "the tenure's first renewal").toBe(2);
    clock.advance(61_000);
    await permit.check();
    expect(permit.reads).toBe(3);
    expect(appends(), "the look renewed a claim a minute old").toBe(2);
    expect(claims()).toBe(1);
  });

  it("the write door closes 450 s after the claim was written, not after the look that held it", async () => {
    const { clock, permit } = await organizing();
    clock.advance(61_000);
    await permit.check();
    clock.advance(61_000);
    await permit.check();
    clock.advance(388_000);
    expect(permit.standing(), "449 s since the claim was written").toBe("held");
    clock.advance(1_000);
    expect(permit.standing(), "450 s since the claim was written, 389 s since the look").toBe("stale");
  });

  it("ten minutes of looks a minute apart write five claims and leave one", async () => {
    const { clock, permit, appends, claims } = await organizing();
    for (let i = 0; i < 10; i++) { clock.advance(61_000); await permit.check(); }
    expect(permit.reads).toBe(11);
    expect(appends()).toBe(5);
    expect(claims()).toBe(1);
  });
});
