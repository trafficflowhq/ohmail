import * as mailboxStore from "../src/mailboxes.js";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { expect, it, vi } from "vitest";
import { createLogger } from "@trafficflow/core";
import { attachSection } from "../src/start/attach.js";
import type { WorkerScope } from "../src/start/scope.js";
import { TAIL_SECTION_PLAN } from "../src/cycle-tail-plan.js";
import { reasons, startMeter, byReason, meter } from "../src/cost-meter.js";
import { observeStatements } from "@trafficflow/db/cloud";

it("covers the clocks and every named tail section", () => {
  for (const name of [
    "doorbell.floor",
    "doorbell.signal",
    "heartbeat.verify",
    "heartbeat.pulse",
    "alert",
    "roster.timer",
    "roster.request",
    "screener.sample",
    "calendar.bell",
    "calendar.turn",
    "cycle.overhead",
    "cycle.visit.full",
    "cycle.visit.import",
    "presence",
    "push_wake",
    "api_cron",
    "signal_poll",
    ...TAIL_SECTION_PLAN.map((s) => "tail." + s.name),
  ]) {
    expect(reasons).toContain(name);
  }
});

it("logs only counts and keeps concurrent reads separate", async () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const logger = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const close = startMeter(true, 60000, logger, 3);
  try {
    const pool = { options: { shared: {} as { statement?: (sql: string) => void } } };
    observeStatements(pool);
    const address = ["fixture", "example.invalid"].join("@");
    await Promise.all(
      (["roster.timer", "alert"] as const).map((name) =>
        byReason(name, async () => {
          await Promise.resolve();
          pool.options.shared.statement?.("select private_column from private_table");
          if (name === "alert") pool.options.shared.statement?.("update private_table");
        }),
      ),
    );
    meter()?.socket("private-mailbox").onCommand(address);
    vi.advanceTimersByTime(60000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(address);
    expect(lines[0]).not.toMatch(/private-|private_|select private/);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      event: "worker_cost_window",
      shard: 3,
      statements: 3,
      reasons: { "roster.timer": { select: 1 }, alert: { select: 1, update: 1 } },
    });
  } finally {
    close();
    vi.useRealTimers();
  }
  expect(meter()).toBeUndefined();
});

it("keeps the driver hook empty while disabled", () => {
  const pool = { options: { shared: {} as { statement?: (sql: string) => void } } };
  observeStatements(pool);
  const stop = startMeter(false, 60000);
  try {
    expect(meter()).toBeUndefined();
    expect(pool.options.shared.statement).toBeUndefined();
  } finally {
    stop();
  }
});

it("counts missed scans once and carries live IDLE time over a window boundary", () => {
  vi.useFakeTimers();
  const stop = startMeter(true, 0);
  try {
    const m = meter()!;
    m.signal("one");
    const first = m.socket("a");
    first.onSocketState("open");
    first.onSocketState("watch");
    vi.advanceTimersByTime(500);
    first.onCommand("IDLE");
    vi.advanceTimersByTime(1500);
    m.floor(["one"], Date.now());
    expect(m.window()).toMatchObject({
      floor_found_unsignalled: 0,
      attachedMs: 2000,
      idleMs: 1500,
      socketPeak: 1,
      opened: 1,
    });
    vi.advanceTimersByTime(500);
    m.floor(["one", "two"], Date.now());
    first.onCommand("DONE");
    first.onSocketState("close");
    m.socket("a").onSocketState("open");
    expect(m.window()).toMatchObject({
      floor_found_unsignalled: 1,
      attachedMs: 500,
      idleMs: 500,
      reconnects: 1,
      opened: 1,
    });
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("leaves the folder watch's fields out while the watch is off, and keeps the NOTIFY count", () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const log = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const close = startMeter(true, 60000, log);
  try {
    const adapter = new ImapAdapter({ host: "private-host.invalid", port: 993, secure: true, auth: { user: "fixture", pass: "fixture" } });
    Object.assign(adapter, { client: { capabilities: new Map([["NOTIFY", true], ["CONDSTORE", true]]), serverInfo: { name: "Dovecot" } } });
    meter()!.observeFleet(() => [{ adapter }]);
    vi.advanceTimersByTime(60000);
    const window = JSON.parse(lines[0]!);
    expect(Object.keys(window).filter((key) => key.startsWith("folder_"))).toEqual([]);
    expect(window.capabilities.all.notify).toBe(1);
  } finally {
    close();
    vi.useRealTimers();
  }
});

it("counts the folder watch per window and carries its open connections across windows", () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const log = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const close = startMeter(true, 60000, log, 0, true);
  try {
    const m = meter()!;
    m.folder("opened");
    m.folder("opened");
    for (const event of ["command", "command", "notice", "notice", "notice", "notice", "notice", "notice"] as const) m.folder(event);
    for (const event of ["ignored", "same", "arrival", "echo", "change", "capped", "wake"] as const) m.folder(event);
    m.wake("folder.notify");
    vi.advanceTimersByTime(60000);
    m.folder("closed");
    m.folder("failed");
    vi.advanceTimersByTime(60000);
    const [first, second] = lines.map((line) => JSON.parse(line));
    expect(first).toMatchObject({
      folder_watch_live: 2, folder_watch_skipped: 0, folder_watch_opened: 2, folder_watch_closed: 0, folder_watch_commands: 2,
      folder_notices: 6, folder_ignored: 1, folder_same: 1, folder_arrivals: 1, folder_echoes: 1,
      folder_changes: 1, folder_capped: 1, folder_wakes: 1, wakes: { "folder.notify": 1 },
    });
    expect(second).toMatchObject({
      folder_watch_live: 1, folder_watch_opened: 0, folder_watch_closed: 1, folder_watch_failed: 1, folder_notices: 0,
    });
  } finally {
    close();
    vi.useRealTimers();
  }
});

it("counts each attached mailbox once, including the joint capability, across windows", () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const log = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const close = startMeter(true, 60000, log);
  try {
    const box = (host: string, features: string[], name = "private-server") => {
      const adapter = new ImapAdapter({
        host,
        port: 993,
        secure: true,
        auth: { user: "fixture", pass: "fixture" },
      });
      Object.assign(adapter, {
        client: { capabilities: new Map(features.map((key) => [key, true])), serverInfo: { name } },
      });
      return { adapter };
    };
    const fleet = new Map([
      ["private-one", box("IMAP.GMAIL.COM.", ["IDLE", "CONDSTORE"])],
      ["private-two", box("imap.googlemail.com", ["LIST-STATUS"])],
      ["private-three", box("outlook.office365.com", ["IDLE"])],
      ["private-four", box("imap.mail.me.com", ["QRESYNC"])],
      ["private-five", box("imap.gmx.net", [])],
      [
        "private-six",
        box("private-host.invalid", ["IDLE", "CONDSTORE", "QRESYNC", "LIST-STATUS", "NOTIFY"], "Dovecot"),
      ],
      ["private-seven", box("imap.gmail.com.private-host.invalid", ["private-feature", "NOTIFY"])],
    ]);
    const m = meter()!;
    m.observeFleet(() => fleet.values());
    vi.advanceTimersByTime(60000);
    const first = JSON.parse(lines[0]!).capabilities;
    // `notify` needs CONDSTORE beside NOTIFY, so the seventh (NOTIFY alone) is not counted.
    expect(first.all).toEqual({
      mailboxes: 7,
      idle: 3,
      condstore: 2,
      qresync: 2,
      listStatus: 2,
      listStatusAndCondstore: 1,
      notify: 1,
    });
    expect(first.gmail).toMatchObject({ mailboxes: 2, listStatusAndCondstore: 0 });
    expect(first.microsoft).toMatchObject({ idle: 1, condstore: 0 });
    expect(first.icloud.qresync).toBe(1);
    expect(first.gmx_other.mailboxes).toBe(1);
    expect(first.other).toMatchObject({ mailboxes: 2, listStatusAndCondstore: 1, notify: 1 });
    expect(first.gmail.notify).toBe(0);
    expect(Object.keys(first).sort()).toEqual(["all", "gmail", "gmx_other", "icloud", "microsoft", "other"]);
    vi.advanceTimersByTime(60000);
    expect(JSON.parse(lines[1]!).capabilities).toEqual(first);
    fleet.delete("private-six");
    fleet.set("private-one", box("imap.gmail.com", ["CONDSTORE", "LIST-STATUS"]));
    vi.advanceTimersByTime(60000);
    const last = JSON.parse(lines[2]!).capabilities;
    expect(last.all.mailboxes).toBe(6);
    expect(last.gmail).toMatchObject({ mailboxes: 2, listStatusAndCondstore: 1 });
    expect(last.other).toMatchObject({ mailboxes: 1, listStatusAndCondstore: 0 });
    log.info("worker_cost_window", {
      capabilities: { "private-family": { idle: 1 }, gmail: { "private-feature": 2, idle: "private-value" } },
    });
    expect(lines.join("")).not.toMatch(/private-|imap\.|office365/);
  } finally {
    close();
    vi.useRealTimers();
  }
});

it("skips a broken capability window and logs the next interval safely", () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const log = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const stop = startMeter(true, 60000, log);
  try {
    const adapter = Object.create(ImapAdapter.prototype) as ImapAdapter;
    const caps = vi.spyOn(adapter, "workerCapabilities").mockImplementationOnce(() => {
      throw new Error("private failure");
    });
    meter()!.observeFleet(() => [{ adapter }]);
    meter()!.statement("select");
    expect(() => vi.advanceTimersByTime(60000)).not.toThrow();
    expect(caps).toHaveBeenCalledOnce();
    expect(lines.map((line) => JSON.parse(line).event)).toEqual(["worker_cost_sample_dropped"]);
    expect(lines.join("")).not.toMatch(/private failure|worker_cost_window/);
    meter()!.observeFleet(() => []);
    meter()!.statement("update");
    vi.advanceTimersByTime(60000);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      event: "worker_cost_window",
      elapsedMs: 60000,
      statements: 1,
      classes: { update: 1 },
    });
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("forgets detached sockets and keeps a shared account signal until its last mailbox leaves", async () => {
  const stop = startMeter(true, 0);
  try {
    const m = meter()!;
    const runtime = (mailboxId: string) => ({
      mailboxId,
      accountId: "shared",
      deps: {},
      adapter: { close: async () => {} },
    });
    const scope = {
      runtimes: new Map([
        ["first", runtime("first")],
        ["second", runtime("second")],
      ]),
      dutyMailboxes: [],
      gapClearances: new Map(),
      log: { info: vi.fn() },
    } as unknown as WorkerScope;
    attachSection(scope);
    const first = scope.runtimes.get("first")!;
    const second = scope.runtimes.get("second")!;
    m.signal("shared");
    const socket = m.socket("first");
    socket.onSocketState("open");
    socket.onSocketState("close");
    await scope.detach({ ...first }, "stale");
    socket.onSocketState("open");
    expect(m.window().reconnects).toBe(1);
    await scope.detach(first, "removed");
    m.floor(["shared"], Date.now());
    m.socket("first").onSocketState("open");
    expect.soft(m.window()).toMatchObject({ reconnects: 0, floor_found_unsignalled: 0 });
    await scope.detach(second, "removed");
    m.floor(["shared"], Date.now());
    expect(m.window().floor_found_unsignalled).toBe(1);
  } finally {
    stop();
  }
});

it("counts a fresh socket as a reconnect only while the same mailbox stays assigned", () => {
  const stop = startMeter(true, 0);
  try {
    const m = meter()!;
    const box = { mailboxId: "box", accountId: "first" };
    const next = { ...box };
    const reassigned = { ...box, accountId: "second" };
    const socket = m.socket(box.mailboxId);
    socket.onSocketState("open");
    socket.onSocketState("close");
    m.detach(box, new Map(), [box]);
    m.refreshRoster([box], new Map([[next.mailboxId, next]]));
    m.beginAttach(next);
    const retry = m.socket(next.mailboxId);
    retry.onSocketState("open");
    expect(m.window().reconnects).toBe(1);
    retry.onSocketState("close");
    m.detach(next, new Map(), [next]);
    m.refreshRoster([next], new Map([[reassigned.mailboxId, reassigned]]));
    m.beginAttach(reassigned);
    m.socket(reassigned.mailboxId).onSocketState("open");
    expect(m.window().reconnects).toBe(0);
  } finally {
    stop();
  }
});

it("forgets detached mailboxes even when an auth retry expires before connecting", async () => {
  vi.useFakeTimers();
  const stop = startMeter(true, 0);
  const creds = vi.spyOn(mailboxStore, "loadMailboxCreds").mockResolvedValue({
    imap: { host: "fake.invalid", port: 993, secure: true, auth: { user: "fixture", pass: "fixture" } },
  });
  try {
    const m = meter()!;
    const close = vi.fn(async () => {});
    const connect = vi.fn();
    const scope = {
      runtimes: new Map(), gapClearances: new Map(), closeGrace: new Map(),
      awaitingCreds: new Set(), announced: { creds: new Set() }, smtpSizeAttempted: new Set(),
      dialHostGuard: { check: async () => null }, forAccount: () => ({ repo: {} }), config: {}, attachPool: { queuedMs: () => 0 },
      makeAdapter: () => {
        vi.setSystemTime(Date.now() + 1);
        return { close, connect };
      },
      log: { info: vi.fn() },
    } as unknown as WorkerScope;
    attachSection(scope);
    const ticket = { checkpoint() {}, bind() {} } as Parameters<typeof scope.attach>[1];
    for (let i = 0; i < 100; i++) {
      const id = String(i);
      const box = {
        mailboxId: id, accountId: id, status: "error", errorCode: "auth",
        failedAt: new Date(Date.now() - 86_400_000 + 1),
      } as Parameters<typeof scope.attach>[0];
      scope.dutyMailboxes = [box];
      const rt = { ...box, adapter: { close: async () => {} }, deps: {} } as Parameters<typeof scope.detach>[0];
      scope.runtimes.set(id, rt);
      m.signal(id);
      const socket = m.socket(id);
      socket.onSocketState("open");
      socket.onSocketState("close");
      await scope.detach(rt, "retry");
      if (i % 2 === 0) await scope.attach(box, ticket);
    }
    expect(close).toHaveBeenCalledTimes(50);
    expect(connect).not.toHaveBeenCalled();
    expect(m["signals"].size).toBe(0);
    expect(m["seen"].size).toBe(0);
  } finally {
    creds.mockRestore();
    stop();
    vi.useRealTimers();
  }
});

import { QuietAudit } from "../src/start/quiet-turn.js";

it("logs distinct quiet mailboxes and the live Dovecot roster without starting a watch", async () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const log = createLogger({ service: "worker", level: "info", sink: (line) => lines.push(line) });
  const stop = startMeter(true, 60000, log);
  try {
    const box = (name: string, watchArmed: boolean) => {
      const adapter = Object.create(ImapAdapter.prototype) as ImapAdapter;
      Object.assign(adapter, {
        watchArmed,
        config: { auth: {}, host: "fixture.invalid" },
        client: { capabilities: new Set(["IDLE", "CONDSTORE", "LIST-STATUS"]), serverInfo: { name } },
      });
      return { adapter };
    };
    const fleet = [box("other", true), box("Dovecot", false), box("Dovecot", true)];
    meter()!.observeFleet(() => fleet);
    const audit = new QuietAudit(vi.fn());
    for (const id of ["private-first", "private-first", "private-second", "private-busy"]) {
      await audit.compare("turn", "shadow", "cycle.visit.full", "shared", async () => {
        if (id === "private-busy") meter()!.worked();
      }, undefined, id);
    }
    vi.advanceTimersByTime(60000);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      agree_quiet: 3, agree_quiet_mailboxes: 2, eligible_dovecot: 1,
    });
    fleet.pop();
    vi.advanceTimersByTime(60000);
    expect(JSON.parse(lines[1]!)).toMatchObject({ agree_quiet_mailboxes: 0, eligible_dovecot: 0 });
    expect(lines.join("")).not.toContain("private-");
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("counts each quiet mailbox once per window even when it returns in the next window", async () => {
  const stop = startMeter(true, 0);
  try {
    const audit = new QuietAudit(vi.fn());
    const turn = (id: string) =>
      audit.compare("turn", "shadow", "cycle.visit.full", "shared", async () => {}, undefined, id);
    await turn("first");
    await turn("second");
    await turn("first");
    expect(meter()!.window()).toMatchObject({ agree_quiet: 3, agree_quiet_mailboxes: 2 });
    await turn("second");
    await turn("second");
    expect(meter()!.window()).toMatchObject({ agree_quiet: 2, agree_quiet_mailboxes: 1 });
  } finally {
    stop();
  }
});
