import { randomUUID } from "node:crypto";
import { describe, it, expect, afterEach, vi } from "vitest";
import { ImapFlow } from "imapflow";
import { ImapAdapter } from "../../src/adapters/imap.js";
import type { ImapConfig } from "../../src/adapters/imap-types.js";
import { CONDSTORE_HOST, CONDSTORE_PORT, greenmailConfig, eml, probeCondstore, seedInbox, waitFor } from "./_imapenv.js";
import { FIXTURE_DOOR } from "./_door.js";
import { connectedWithOwnClient } from "./_own-client.js";

describe("ImapAdapter.watch (GreenMail IDLE)", () => {
  let adapter: ImapAdapter | undefined;
  afterEach(async () => { await adapter?.close(); adapter = undefined; });

  it("wakes on the short INBOX poll when the server lacks IDLE and the app is active", async () => {
    const cfg = greenmailConfig();
    const connected = await connectedWithOwnClient(cfg);
    adapter = connected.adapter;
    connected.client.capabilities.delete("IDLE");
    let fired = false;
    const stop = await adapter.watch(() => { fired = true; }, { active: async () => true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      fired = false;
      await seedInbox(cfg, randomUUID() + "@x");
      await waitFor(() => fired, 4_000);
      expect(fired).toBe(true);
    } finally {
      await stop();
    }
  }, 10_000);

  it("returns only new INBOX creates and leaves flag, deletion and history cursors for the walk", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg);
    await adapter.connect();
    await adapter.ensureFolders(FIXTURE_DOOR);
    const old = await seedInbox(cfg, randomUUID() + "@x");
    const first = await adapter.changesSince({ folders: {} });
    const inbox = first.newCursor.folders.INBOX!;
    const cursor = {
      folders: { INBOX: { ...inbox, known: [{ uid: old.uid, messageId: null, seen: false }] } },
      budgetStop: { folder: "Sent", uidValidity: "1", uid: 1 },
    };
    const fresh = await seedInbox(cfg, randomUUID() + "@x");
    await adapter.setFlags({ folder: "INBOX", ref: old.ref }, { seen: true }, FIXTURE_DOOR);
    const batch = await adapter.changesSince(cursor, { inboxOnly: true });
    expect(batch.creates.map((ch) => ch.locator.ref)).toEqual([fresh.ref]);
    expect(batch.newCursor.folders).toEqual({});
    expect(batch.flagChanges).toEqual([]);
    expect(batch.deletes).toEqual([]);
    cursor.folders.INBOX.known.push({ uid: fresh.uid, messageId: null, seen: false });
    expect((await adapter.changesSince(cursor, { inboxOnly: true })).creates).toHaveLength(0);
    const next = await adapter.changesSince(cursor);
    expect(next.creates).toHaveLength(0);
    expect(next.flagChanges).toContainEqual({
      type: "flag", locator: { folder: "INBOX", ref: old.ref }, seen: true,
    });
    expect(next.newCursor.folders.INBOX!.uidNext).toBeGreaterThan(fresh.uid);
  });

  it("fires onSignal when a new message arrives in INBOX", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg);
    await adapter.connect();

    let fired = 0;
    const stop = await adapter.watch(() => { fired += 1; });

    // deliver a message via a second connection
    const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
    await c.connect();
    await c.append("INBOX", eml({ from: "ping@x.example", subject: "idle", messageId: "idle1@x" }));
    await c.logout();

    await waitFor(() => fired > 0, 28000);
    expect(fired).toBeGreaterThan(0);
    await stop();
  }, 32000);
});

/**
 * THE DOORBELL AFTER A DELETE. On a QRESYNC server (Dovecot) an INBOX expunge arrives as VANISHED,
 * which imapflow 1.7.8 never counted against `exists`: the next arrival's EXISTS equalled the stale
 * count and was dropped, so `onSignal` never rang. Our own filing and another client's delete, on
 * Dovecot and on GreenMail (EXPUNGE, the control).
 */
function dovecotConfig(): ImapConfig {
  return {
    host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false,
    auth: { user: `t-${randomUUID()}@trafficflow.test`, pass: "testpass-password" },
  };
}

const CONDSTORE = await probeCondstore();
const SERVERS = [
  { name: "GreenMail", config: greenmailConfig, enabled: true },
  { name: "Dovecot", config: dovecotConfig, enabled: CONDSTORE.ok },
];
const RING_MS = 5_000;

for (const server of SERVERS) {
  describe.skipIf(!server.enabled)(`ImapAdapter.watch after a delete (${server.name})`, () => {
    const open: Array<() => Promise<unknown>> = [];
    afterEach(async () => { for (const c of open.splice(0).reverse()) await c().catch(() => undefined); });

    const flow = async (cfg: ImapConfig): Promise<ImapFlow> => {
      const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
      await c.connect();
      return c;
    };
    const deliver = async (cfg: ImapConfig, tag: string): Promise<void> => {
      const c = await flow(cfg);
      await c.append("INBOX", eml({ from: "ping@x.example", subject: tag, messageId: `${tag}-${randomUUID()}@x` }));
      await c.logout();
    };
    const serverCount = async (cfg: ImapConfig): Promise<number> => {
      const c = await flow(cfg);
      try { return (await c.status("INBOX", { messages: true })).messages ?? -1; } finally { await c.logout(); }
    };
    const clients = new WeakMap<ImapAdapter, ImapFlow>();
    const connected = async (cfg: ImapConfig): Promise<ImapAdapter> => {
      const { adapter, client } = await connectedWithOwnClient(cfg);
      clients.set(adapter, client);
      return adapter;
    };
    const clientCount = (adapter: ImapAdapter): number => {
      const mb = clients.get(adapter)!.mailbox;
      return mb ? mb.exists : -1;
    };

    it("after filing the one INBOX mail, the next arrival rings and the count is the server's", async () => {
      const cfg = server.config();
      const adapter = await connected(cfg);
      open.push(() => adapter.close());
      await adapter.ensureFolders(FIXTURE_DOOR);
      const seed = await seedInbox(cfg, `seed-${randomUUID()}@x`);
      let fired = 0;
      const stop = await adapter.watch(() => { fired += 1; });
      open.push(stop);
      await adapter.move({ folder: "INBOX", ref: seed.ref }, "ohmail/News", FIXTURE_DOOR);
      await adapter.rearmWatch();
      expect(clientCount(adapter), "the client's INBOX count after the filing").toBe(await serverCount(cfg));
      fired = 0;
      await deliver(cfg, "after-filing");
      await waitFor(() => fired > 0, RING_MS).catch(() => undefined);
      expect(fired, "the arrival after the filing did not ring").toBeGreaterThan(0);
    }, 30_000);

    it("after another client deletes the one INBOX mail, the next arrival rings", async () => {
      const cfg = server.config();
      await seedInbox(cfg, `seed-${randomUUID()}@x`);
      const adapter = await connected(cfg);
      open.push(() => adapter.close());
      let fired = 0;
      const stop = await adapter.watch(() => { fired += 1; });
      open.push(stop);
      const other = await flow(cfg);
      await other.mailboxOpen("INBOX");
      await other.messageDelete("1:*");
      await other.logout();
      await waitFor(() => clientCount(adapter) === 0, RING_MS).catch(() => undefined);
      fired = 0;
      await deliver(cfg, "after-delete");
      await waitFor(() => fired > 0, RING_MS).catch(() => undefined);
      expect(fired, "the arrival after the other client's delete did not ring").toBeGreaterThan(0);
    }, 30_000);
  });
}

describe("the worker's single INBOX watch", () => {
  it("sets a bounded renewal on the existing IDLE connection", async () => {
    const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
    try {
      const stop = await adapter.watch(() => {});
      expect(Reflect.get(client, "maxIdleTime")).toBe(25 * 60_000);
      await stop();
    } finally { await adapter.close(); }
  });

  it("can stop IDLE even on a capable server and still detect new mail", async () => {
    const cfg = greenmailConfig();
    const { adapter, client } = await connectedWithOwnClient(cfg);
    let rings = 0;
    const idle = vi.spyOn(client, "idle");
    try {
      const stop = await adapter.watch(() => { rings++; }, { idle: false, active: async () => true });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(idle).not.toHaveBeenCalled();
      await seedInbox(cfg, randomUUID());
      await waitFor(() => rings > 0, 4_000);
      expect(rings).toBeGreaterThan(0);
      await stop();
    } finally { await adapter.close(); }
  });

  it("defaults to a modest poll without any app activity signal", async () => {
    const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
    client.capabilities.delete("IDLE");
    const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 1, uidValidity: 1n } as never);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const stop = await adapter.watch(() => {});
      await vi.advanceTimersByTimeAsync(30_000);
      expect(status).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(status).toHaveBeenCalledTimes(2);
      await stop();
    } finally { vi.useRealTimers(); await adapter.close(); }
  });

  it("paces fallback checks by activity, slows after errors and stops cleanly", async () => {
    const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
    client.capabilities.delete("IDLE");
    let active = false;
    const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 1, uidValidity: 1n } as never);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const stop = await adapter.watch(() => {}, { active: async () => active });
      await vi.advanceTimersByTimeAsync(3_000);
      const cold = status.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(status.mock.calls.length).toBe(cold);
      active = true;
      await vi.advanceTimersByTimeAsync(60_000);
      const hot = status.mock.calls.length;
      expect(hot).toBeGreaterThan(cold);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(status.mock.calls.length).toBeGreaterThan(hot);
      status.mockRejectedValue(new Error("busy"));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(status.mock.calls.length - hot).toBeLessThan(7);
      await stop();
      const ended = status.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(status.mock.calls.length).toBe(ended);
    } finally { vi.useRealTimers(); await adapter.close(); }
  });
});

it("honours a provider throttle longer than the usual fallback delay", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  const status = vi.spyOn(client, "status").mockRejectedValue({ code: "ETHROTTLE", throttleReset: 90_000 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(() => {}, { idle: false });
    await vi.advanceTimersByTimeAsync(91_000);
    expect(status).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(2);
    await stop();
  } finally { vi.useRealTimers(); await adapter.close(); }
});

it("keeps checking a non-IDLE inbox on the inactive cadence when app activity is unavailable", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  client.capabilities.delete("IDLE");
  const status = vi.spyOn(client, "status")
    .mockResolvedValueOnce({ messages: 0, uidNext: 1 } as never)
    .mockResolvedValue({ messages: 0, uidNext: 2 } as never);
  const signal = vi.fn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(signal, { active: async () => { throw new Error("activity unavailable"); } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(status).toHaveBeenCalledOnce();
    expect(signal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(23_000);
    expect(status).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(status).toHaveBeenCalledTimes(2);
    expect(signal).toHaveBeenCalledWith("arrival");
    await stop();
  } finally { vi.useRealTimers(); await adapter.close(); }
});

it("backs off quiet foreground checks on a server without IDLE", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  client.capabilities.delete("IDLE");
  const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 1 } as never);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(() => {}, { active: async () => true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(status.mock.calls.length).toBeLessThanOrEqual(10);
    await stop();
  } finally { vi.useRealTimers(); await adapter.close(); }
});

it("checks Gmail for a missed arrival only while active and resumes IDLE", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  Reflect.set(adapter, "gmail", true);
  const idle = vi.spyOn(client, "idle").mockResolvedValue(true);
  const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 7 } as never);
  const signal = vi.fn();
  let active = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(signal, { active: async () => active });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).not.toHaveBeenCalled();
    expect(idle).toHaveBeenCalled();
    const starts = idle.mock.calls.length;
    active = true;
    const lock = await client.getMailboxLock("INBOX");
    Reflect.set(client, "idling", true);
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(status).not.toHaveBeenCalled();
    } finally {
      Reflect.set(client, "idling", false);
      lock.release();
    }
    await vi.advanceTimersByTimeAsync(15_000);
    expect(status).toHaveBeenCalled();
    expect(signal).toHaveBeenCalled();
    expect(idle.mock.calls.length).toBeGreaterThan(starts);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(status.mock.calls.length).toBeLessThanOrEqual(8);
    const calls = status.mock.calls.length;
    active = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(calls);
    await stop();
    active = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(calls);
  } finally { vi.useRealTimers(); await adapter.close(); }
});

it("keeps a silent fallback connection alive and retries a busy check promptly", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 1, uidValidity: 1n } as never);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(() => {}, { idle: false, active: async () => false });
    const busy = vi.spyOn(client as typeof client & { connectionBusy(): boolean }, "connectionBusy");
    busy.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(status).not.toHaveBeenCalled();
    busy.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(status).toHaveBeenCalledTimes(2);
    busy.mockRestore();
    await stop();
  } finally { vi.useRealTimers(); await adapter.close(); }
});

it("survives GreenMail's thirty second autologout with IDLE disabled and no open app", async () => {
  const adapter = new ImapAdapter(greenmailConfig());
  await adapter.connect();
  try {
    const stop = await adapter.watch(() => {}, { idle: false, active: async () => false });
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 36_000));
      expect(adapter.isLive()).toBe(true);
    } finally { await stop(); }
  } finally { await adapter.close(); }
}, 50_000);

it("retries a skipped Gmail check without issuing extra commands after a real check", async () => {
  const { adapter, client } = await connectedWithOwnClient(greenmailConfig());
  Reflect.set(adapter, "gmail", true);
  vi.spyOn(client, "idle").mockResolvedValue(true);
  const status = vi.spyOn(client, "status").mockResolvedValue({ messages: 0, uidNext: 1, uidValidity: 1n } as never);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stop = await adapter.watch(() => {}, { active: async () => true });
    const lock = await client.getMailboxLock("INBOX");
    Reflect.set(client, "idling", true);
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(status).not.toHaveBeenCalled();
    } finally {
      Reflect.set(client, "idling", false);
      lock.release();
    }
    await vi.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(status).toHaveBeenCalledOnce();
    await stop();
  } finally { vi.useRealTimers(); await adapter.close(); }
});
