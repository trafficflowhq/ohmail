/**
 * A PHONE STARTED AGAIN SHOWS THE MAIL IT HOLDS AT ONCE, WHATEVER THE NETWORK.
 *
 * The real phone engine (`_phone-offline-rig.ts`) under the app's own relaunch — the profile row,
 * `connectProfileById`, `reopenStandaloneMailbox`, `bootEngine` and the Ohbox projection — through a
 * relay that holds the mail server's greeting for HOLD_MS, a login that takes that long. Measured at
 * the base: the session opened only after the held login AND the launch's whole first drain, so the
 * Ohbox was a skeleton for all of it, while an offline start opened at once. The empty store is the
 * positive control: nothing to show, so the launch is still waited for. Runs under the sqlite project.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { connect as netConnect, createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { SqlExecutor, SqlRow, SqlValue } from "@ohmail/client-engine";
import {
  EXPECTED_DIALECT, HOST, ON_DEVICE_STORE, PASS, PORT, SMTP_PORT, dialectSeam, deliver, dirs,
  nodeExecutor, open, seedMailboxId, untilIngested,
} from "./_phone-offline-rig.js";
import { serviceUp } from "@trafficflow/db/testing";
import { startPhoneEngine, startPhoneEngineFromSealed } from "../src/mobile.js";
import { bootEngine, LOCAL_ENGINE_ORIGIN, type MobileEngineDeps } from "../../mobile/src/engine/boot.js";
import { connectProfileById, type PairingEnv } from "../../mobile/src/net/pairing.js";
import { ServerProfileStore, type SecureKV } from "../../mobile/src/state/servers.js";
import { reopenStandaloneMailbox } from "../../mobile/src/engine/standalone-door.js";
import {
  forgetOrganizerSessionForTests, organizerDoor, standaloneHere,
} from "../../mobile/src/engine/organizer-session.js";
import { listSurface } from "../../mobile/src/state/surface.js";

/** The run's one probe (test/setup/services.global.ts), at the address this file dials. */
const SERVER_UP = ON_DEVICE_STORE ? serviceUp("greenmail", `${HOST}:${PORT}`).up : false;

const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** How long the relay holds the server's greeting on a relaunch — a login that slow. */
const HOLD_MS = Number(process.env.OHMAIL_RELAUNCH_HOLD_MS ?? 6000);
const RING = { 1: "c".repeat(64) };
const SENDER = "a.friend@known.example";

/**
 * THE PHONE'S ROUTE TO ITS MAIL SERVER, with a hold on the server's first bytes. `holdMs` applies to
 * connections opened after it is set; `released` counts the holds that have ended, so zero is the
 * proof a reading was taken before any login. `target` can be moved, so the sealed port stays put.
 */
class Relay {
  private server: Server | null = null;
  private readonly live = new Set<Socket>();
  holdMs = 0;
  released = 0;
  port = 0;
  constructor(public target: { host: string; port: number }) {}
  async open(): Promise<void> {
    this.server = createServer((inbound) => {
      const outbound = netConnect(this.target);
      this.live.add(inbound).add(outbound);
      const end = (): void => {
        inbound.destroy(); outbound.destroy();
        this.live.delete(inbound); this.live.delete(outbound);
      };
      inbound.on("error", end).on("close", end);
      outbound.on("error", end).on("close", end);
      let held: Buffer[] | null = null;
      if (this.holdMs > 0) {
        held = [];
        setTimeout(() => {
          this.released += 1;
          const bytes = held ?? [];
          held = null;
          for (const b of bytes) if (!inbound.destroyed) inbound.write(b);
        }, this.holdMs);
      }
      outbound.on("data", (b: Buffer) => { if (held !== null) held.push(b); else inbound.write(b); });
      inbound.on("data", (b: Buffer) => outbound.write(b));
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", () => r()));
    const addr = this.server.address();
    this.port = typeof addr === "object" && addr !== null ? addr.port : 0;
  }
  async close(): Promise<void> {
    for (const s of [...this.live]) s.destroy();
    this.live.clear();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

/** A server that greets and refuses every sign-in — a password changed at the provider. */
async function refusingImap(): Promise<{ port: number; close(): Promise<void> }> {
  const live = new Set<Socket>();
  const srv = createServer((sock) => {
    live.add(sock);
    sock.on("error", () => undefined).on("close", () => live.delete(sock));
    const write = (s: string): void => { if (!sock.destroyed) sock.write(s); };
    let buf = "";
    sock.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const [tag, cmd] = buf.slice(0, i).split(" ");
        buf = buf.slice(i + 2);
        const c = (cmd ?? "").toUpperCase();
        if (c === "CAPABILITY") write(`* CAPABILITY IMAP4rev1\r\n${tag} OK done\r\n`);
        else if (c === "LOGIN") write(`${tag} NO [AUTHENTICATIONFAILED] refused\r\n`);
        else if (c === "LOGOUT") write(`* BYE\r\n${tag} OK\r\n`);
        else write(`${tag} NO unsupported\r\n`);
      }
    });
    write("* OK ready\r\n");
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  return {
    port: (srv.address() as { port: number }).port,
    close: () => new Promise<void>((r) => { for (const s of live) s.destroy(); srv.close(() => r()); }),
  };
}

const relays: Relay[] = [];
const closers: Array<() => Promise<void>> = [];
const mirrors: import("node:sqlite").DatabaseSync[] = [];

afterEach(async () => {
  forgetOrganizerSessionForTests();
  while (open.length > 0) await open.pop()!.stop().catch(() => undefined);
  while (relays.length > 0) await relays.pop()!.close();
  while (closers.length > 0) await closers.pop()!();
  for (const m of mirrors.splice(0)) { try { m.close(); } catch { /* closed by the store */ } }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function memoryKV(): SecureKV {
  const map = new Map<string, string>();
  return {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => void map.set(k, v),
    remove: async (k) => void map.delete(k),
  };
}

/** The app's mirror databases, on disk in this phone's directory so a relaunch reopens them. */
function mirrorDeps(dir: string): MobileEngineDeps {
  return {
    openExecutor: (name: string): SqlExecutor => {
      const db = new sqlite.DatabaseSync(join(dir, `${name.replace(/[^A-Za-z0-9.-]/g, "_")}.db`));
      mirrors.push(db);
      return {
        async all(sql: string, params: ReadonlyArray<SqlValue> = []): Promise<SqlRow[]> {
          return db.prepare(sql).all(...params) as SqlRow[];
        },
        async batch(statements): Promise<void> {
          db.exec("BEGIN IMMEDIATE");
          try {
            for (const { sql, params = [] } of statements) db.prepare(sql).run(...params);
            db.exec("COMMIT");
          } catch (err) { db.exec("ROLLBACK"); throw err; }
        },
      };
    },
    deleteDatabase: async () => undefined,
    uuid: () => randomUUID(),
    fetch: async () => { throw new Error("the global transport was used on the standalone door"); },
  };
}

interface PhoneOnDisk { dir: string; file: string; installId: string; accountId: string; relay: Relay; user: string }

/**
 * THE FIRST CONNECT, as the door press does it, and — unless `drain` is false — one session over it
 * that takes the mail in: a Yes for SENDER (a rule, so their letters are Ohbox rows) and the pulls
 * that bring the letters and the rule into the mirror. `letters: false` is an empty mailbox whose
 * first pass finished; `drain: false` a first connect whose first pass was never recorded — the
 * password is sealed and the store holds nothing. Connect signs in before it opens a mailbox, so
 * that store is made the way a kill mid-way through the first pass leaves it.
 */


/** The cold launch the app makes, through its own seams. Answers when the session is live. */
async function relaunchApp(phone: PhoneOnDisk): Promise<{ ms: number; outcome: Awaited<ReturnType<typeof connectProfileById>> }> {
  const env: PairingEnv = {
    profiles: new ServerProfileStore(memoryKV()),
    engineDeps: mirrorDeps(phone.dir),
    standalone: {
      door: () => organizerDoor(),
      reopen: () => reopenStandaloneMailbox({
        startFromSealed: async (deps) => {
          const started = await startPhoneEngineFromSealed({ ...deps, exec: dialectSeam(nodeExecutor(phone.file)) } as never);
          if (started.kind === "started") open.push(started.engine);
          return started as never;
        },
        platform: async () => ({ kind: "ready" as const, exec: {}, keks: RING }),
        machineName: () => "the relaunched phone",
        installId: async () => phone.installId,
      }),
      removeEngine: async () => { throw new Error("nothing here removes the engine"); },
      standDownAway: async () => undefined,
    },
  };
  const row = await env.profiles.addStandalone({ origin: LOCAL_ENGINE_ORIGIN, flavor: "local", accountId: phone.accountId });
  const t0 = Date.now();
  const outcome = await connectProfileById(env, row.id);
  return { ms: Date.now() - t0, outcome };
}

const onServer = ON_DEVICE_STORE && SERVER_UP;


describe("the premise", () => {
  it("runs on the device store against a mail server that answers, or says which is missing", () => {
    if (EXPECTED_DIALECT !== "sqlite") {
      expect(ON_DEVICE_STORE, "the default project has no device store; this file runs under the sqlite one").toBe(false);
      return;
    }
    expect(SERVER_UP, `no IMAP server answered at ${HOST}:${PORT}`).toBe(true);
  });
});
