import { beforeEach, describe, expect, it } from "vitest";

import { memoryImapServer, type MemoryImapServer } from "./_metaworld.js";
import { resetMetaMemos } from "../../src/adapters/meta-memo.js";
import {
  DEFAULT_STALE_AFTER_MS, claimRenewAfterMs, formatClaim, makeLeaseIo, runLeaseGate,
  type LeaseGateResult, type LeaseSelf, type TakeoverAuthorization,
} from "../../src/adapters/organizer-lease.js";

/**
 * A CLAIM IS RENEWED WHEN IT HAS STOOD A QUARTER OF THE WINDOW, NOT AT EVERY GATE. Every renewal is
 * a new message in `ohmail/_meta`, which other mail apps list and search. The gate holds a claim
 * only when its read shows that one claim alone, written and acknowledged by this process, and
 * renews in every other state.
 */

const META = "INBOX.ohmail._meta";
const ID = { installId: "us", mailboxId: "mb-renew-rate" };
const t0 = new Date("2026-12-01T10:00:00.000Z");
const toServerPath = (c: string): string => c.replace(/\//g, ".");
const RENEW_AFTER = claimRenewAfterMs(DEFAULT_STALE_AFTER_MS);

beforeEach(() => { resetMetaMemos(); });

const world = (): MemoryImapServer => memoryImapServer({ prefix: "INBOX.", folders: ["INBOX.ohmail", META] });
const appends = (s: MemoryImapServer): number => s.log.filter((l) => l === `append ${META}`).length;
const claimsIn = (s: MemoryImapServer): string[] => s.tree.get(META)!.messages
  .filter((m) => /^X-Ohmail-Lease: 1\r?$/m.test(m.raw)).map((m) => m.raw);

/** One install gating against one server, its nonce and ring carried as a host carries them. */
function install(server: MemoryImapServer, opts: { renewAfterMs?: number | null; capabilities?: string[] } = {}) {
  const self: LeaseSelf = { installId: ID.installId, kind: "cloud", displayName: "Cloud", lastNonce: null, mintedNonces: [] };
  let at = t0.getTime();
  const state = { capabilities: opts.capabilities ?? ["requests"] };
  return {
    self, state,
    async gate(stepMs = 60_000, takeover?: TakeoverAuthorization): Promise<LeaseGateResult> {
      at += stepMs;
      const r = await runLeaseGate({
        io: makeLeaseIo(server, toServerPath, ID), self, now: new Date(at), capabilities: state.capabilities,
        ...(opts.renewAfterMs === null ? {} : { renewAfterMs: opts.renewAfterMs ?? RENEW_AFTER }),
        ...(takeover === undefined ? {} : { takeover }),
        onNonceMinted: (n) => { self.mintedNonces = [...(self.mintedNonces ?? []), n]; },
      });
      if (r.nonce !== null) self.lastNonce = r.nonce;
      return r;
    },
    now: (): Date => new Date(at),
  };
}

describe("a claim is renewed at a quarter of the window", () => {
  it("the bound is 150 s at the ten-minute window", () => { expect(RENEW_AFTER).toBe(150_000); });

  it("thirty gates a minute apart write eleven claims and leave one", async () => {
    const server = world();
    const us = install(server);
    const verdicts: string[] = [];
    for (let i = 0; i < 30; i++) verdicts.push((await us.gate()).verdict.verdict);
    expect(new Set(verdicts)).toEqual(new Set(["organize"]));
    // Gate 1 claims, gate 2 is the tenure's first renewal, then one renewal every third gate.
    expect(appends(server)).toBe(11);
    expect(claimsIn(server)).toHaveLength(1);
  });

  it("CONTROL: with no bound every gate renews, and still leaves one", async () => {
    const server = world();
    const us = install(server, { renewAfterMs: null });
    for (let i = 0; i < 30; i++) await us.gate();
    expect(appends(server)).toBe(30);
    expect(claimsIn(server)).toHaveLength(1);
  });

  it("a held gate proves custody, keeps its nonce and says how old the claim is", async () => {
    const server = world();
    const us = install(server);
    await us.gate();
    const renewed = await us.gate();
    const held = await us.gate();
    expect(appends(server)).toBe(2);
    expect(held.nonce).toBe(renewed.nonce);
    expect(held.claimAgeMs).toBe(60_000);
    expect(held.continued).toBe(true);
    expect(await held.stamp).toMatchObject({ custody: "held", stamp: { messages: 1 } });
    expect(renewed.claimAgeMs, "a gate that wrote the claim reports no age").toBeUndefined();
  });

  it("the claim is never older than the bound plus one gap when a gate holds it", async () => {
    const server = world();
    const us = install(server);
    await us.gate();
    await us.gate();
    expect((await us.gate(149_999)).claimAgeMs).toBe(149_999);
    expect(appends(server)).toBe(2);
    expect((await us.gate(1)).claimAgeMs, "at the bound the claim is renewed").toBeUndefined();
    expect(appends(server)).toBe(3);
  });
});

describe("every other state renews", () => {
  /** Two gates in: one standing claim, renewed once, which the next gate would hold. */
  async function standing() {
    const server = world();
    const us = install(server);
    await us.gate();
    await us.gate();
    return { server, us, before: appends(server) };
  }
  const foreignClaim = (at: Date, installId = "them"): string => formatClaim({
    installId, kind: "local", displayName: "a desktop", heartbeat: at, claimedAt: at, nonce: `n-${installId}`,
    authorizedAt: null, capabilities: [],
  });

  it("a first claim is renewed once before it is held: a join reads an unrenewed one as racing", async () => {
    const server = world();
    const us = install(server);
    await us.gate();
    expect((await us.gate()).claimAgeMs).toBeUndefined();
    expect(appends(server)).toBe(2);
  });

  it("another install's stale claims beside ours: every gate renews, the residue goes, its newest stays", async () => {
    const { server, us, before } = await standing();
    for (const ago of [7_200_000, 3_600_000]) {
      const at = new Date(t0.getTime() - ago);
      server.seed(META, foreignClaim(at).replace("n-them", `n-them-${ago}`), at);
    }
    expect((await us.gate()).claimAgeMs).toBeUndefined();
    expect((await us.gate()).claimAgeMs, "a folder holding another claim is never held").toBeUndefined();
    expect(appends(server)).toBe(before + 2);
    expect(claimsIn(server).filter((raw) => raw.includes("n-them"))).toHaveLength(1);
    expect(claimsIn(server)).toHaveLength(2);
  });

  it("an older copy of our own claim beside it: renewed, and one claim is left", async () => {
    const { server, us, before } = await standing();
    const old = new Date(t0.getTime() - 60_000);
    server.seed(META, formatClaim({
      installId: ID.installId, kind: "cloud", displayName: "Cloud", heartbeat: old, claimedAt: old, nonce: "left-behind",
      authorizedAt: null, capabilities: ["requests"],
    }), old);
    await us.gate();
    expect(appends(server)).toBe(before + 1);
    expect(claimsIn(server)).toHaveLength(1);
  });

  it("a live takeover is seen: this install stands down and does not hold", async () => {
    const { server, us } = await standing();
    const folder = server.tree.get(META)!;
    folder.messages = folder.messages.filter((m) => !/^X-Ohmail-Lease: 1\r?$/m.test(m.raw));
    const at = new Date(us.now().getTime() + 30_000);
    server.seed(META, formatClaim({
      installId: "them", kind: "local", displayName: "a desktop", heartbeat: at, claimedAt: at, nonce: "n-them",
      authorizedAt: at, capabilities: [],
    }), at);
    expect((await us.gate()).verdict.verdict).toBe("stand_down");
  });

  it("a press offered, a changed capability set, a corrected clock and a new process each renew", async () => {
    for (const change of ["press", "capabilities", "clock", "process"] as const) {
      const { server, us, before } = await standing();
      if (change === "capabilities") us.state.capabilities = [];
      if (change === "clock") us.self.clockCorrected = true;
      if (change === "process") resetMetaMemos();
      const r = await us.gate(60_000, change === "press" ? { authorizedAt: us.now(), intent: "join" } : undefined);
      expect(r.claimAgeMs, change).toBeUndefined();
      expect(appends(server), change).toBe(before + 1);
      expect(claimsIn(server), change).toHaveLength(1);
    }
  });

  it("a wall clock stepped back renews", async () => {
    const { server, us, before } = await standing();
    expect((await us.gate(-5_000)).claimAgeMs).toBeUndefined();
    expect(appends(server)).toBe(before + 1);
  });
});
