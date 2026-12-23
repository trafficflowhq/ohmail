/**
 * A LETTER FROM SOMEBODY THE PERSON WROTE TO LIES IN THE INBOX ON THE MAIL SERVER, where the Ohbox
 * shows it. The desktop engine over its own store against a real Dovecot, read back by an independent
 * client. A letter's UID says whether it ever left: a letter moved out and back has a new one.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ImapAdapter, type ImapConfig } from "@trafficflow/core/adapters/imap";
import { folderState, mailboxes, messages } from "@trafficflow/db/mail";
import { serviceUp } from "@trafficflow/db/testing";
import { createSidecar, type AdapterDialContext, type Sidecar } from "../src/engine.js";
import { rawClient } from "../../../packages/organizer/test/_workerenv.js";
import { rigAppendDates } from "../../../test/support/rig-append-date.js";
import { freshDataDir } from "./_datadir.js";
import { PGLITE_STANDUP_BUDGET_MS } from "./pglite-budget.js";

vi.setConfig({ testTimeout: 2 * PGLITE_STANDUP_BUDGET_MS + 120_000 });

const HOST = process.env.IMAP_CONDSTORE_HOST ?? "127.0.0.1";
const PORT = Number(process.env.IMAP_CONDSTORE_PORT ?? 3144);
const PASS = process.env.IMAP_CONDSTORE_PASS ?? "testpass-password";
const UP = serviceUp("dovecot", `${HOST}:${PORT}`).up;

const DAY = 86_400_000;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

interface Letter { from: string; to: string; cc?: string; subject: string; folder?: string; daysAgo: number }

async function onServer<T>(user: string, fn: (c: Awaited<ReturnType<typeof rawClient>>) => Promise<T>): Promise<T> {
  const c = await rawClient({ host: HOST, port: PORT, secure: false, auth: { user, pass: PASS } });
  try { return await fn(c); } finally { await c.logout().catch(() => undefined); }
}

async function put(user: string, letters: readonly Letter[]): Promise<void> {
  await onServer(user, async (c) => {
    const dates = rigAppendDates(letters.map((l) => l.daysAgo * DAY));
    for (const [n, l] of letters.entries()) {
      const at = dates[n]!;
      const raw = [
        `From: ${l.from}`, `To: ${l.to}`, ...(l.cc ? [`Cc: ${l.cc}`] : []), `Subject: ${l.subject}`,
        `Message-ID: <${randomUUID()}@known-people.example>`, `Date: ${at.toUTCString()}`,
        "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", `The body of ${l.subject}.`, "",
      ].join("\r\n");
      await c.append(l.folder ?? "INBOX", Buffer.from(raw, "utf8"), ["\\Seen"], at);
    }
  });
}

/** Every letter outside Sent and the settings folder: subject to `folder uid`. */
async function places(user: string): Promise<Record<string, string>> {
  return onServer(user, async (c) => {
    const out: Record<string, string> = {};
    for (const box of await c.list()) {
      if (box.flags.has("\\Noselect") || box.path === "Sent" || box.path.endsWith("_meta")) continue;
      const lock = await c.getMailboxLock(box.path);
      try {
        if (c.mailbox && c.mailbox.exists > 0) {
          for await (const m of c.fetch("1:*", { envelope: true, uid: true })) out[m.envelope?.subject ?? ""] = `${box.path} ${m.uid}`;
        }
      } finally { lock.release(); }
    }
    return out;
  });
}

interface Desk { sidecar: Sidecar; lines: { event: string; detail: Record<string, unknown> }[] }

async function launch(user: string, o: { batch?: number; joins?: boolean } = {}): Promise<Desk> {
  const dataDir = await freshDataDir("ohmail-known-people-");
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const lines: Desk["lines"] = [];
  const sidecar = await createSidecar({
    dataDir, address: user, machineName: "the desktop that knows its people",
    imap: { host: HOST, port: PORT, secure: false, auth: { user, pass: PASS }, smtp: { host: HOST, port: 9, secure: false } },
    keks: { 1: Buffer.alloc(32, 9) }, pollIntervalMs: 60 * 60 * 1000,
    log: (event, detail) => { lines.push({ event, detail: (detail ?? {}) as Record<string, unknown> }); },
    ...(o.batch === undefined ? {} : {
      adapterFactory: (cfg: ImapConfig, ctx: AdapterDialContext) =>
        new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError, maxBatchMessages: o.batch! }),
    }),
  });
  cleanups.push(() => sidecar.stop().catch(() => undefined));
  if (o.joins) {
    // What the mailbox door writes for a mailbox added to an account that organizes already.
    const at = new Date();
    await sidecar.db.update(mailboxes).set({ organizeConsentedAt: at, takeoverAuthorizedAt: at, takeoverIntent: "join" });
  }
  await sidecar.start();
  return { sidecar, lines };
}

async function ask(d: Desk, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await d.sidecar.handle(new Request(`http://local${path}`, {
    method, headers: { authorization: `Bearer ${d.sidecar.sessionToken}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** The press of the setup: organize this mailbox, the last year of it. */
async function agree(d: Desk): Promise<void> {
  const res = await ask(d, "POST", `/local/mailboxes/${d.sidecar.world.mailboxId}/organize`,
    { screening: { dormancyDays: 365 }, screenBacklog: true });
  expect(res.status).toBe(200);
}

const desired = async (d: Desk): Promise<Record<string, string>> => Object.fromEntries((await d.sidecar.db
  .select({ subject: messages.subject, folder: folderState.desiredFolder }).from(messages)
  .innerJoin(folderState, eq(folderState.messageId, messages.id))).map((r) => [r.subject, r.folder]));

/** Drains until the mail server says `subject` lies in `folder`, or the deadline; where it lies. */
async function untilIn(d: Desk, user: string, subject: string, folder: string, deadlineMs = 90_000): Promise<string | undefined> {
  const until = Date.now() + deadlineMs;
  for (;;) {
    await d.sidecar.syncUntilQuiet();
    const at = (await places(user))[subject]?.split(" ")[0];
    if (at === folder || Date.now() >= until) return at;
    await new Promise((r) => setTimeout(r, 250));
  }
}

const ANNA = "Anna <anna@people.example>";
const CLARA = "Clara <clara@stranger.example>";

describe.runIf(UP)("letters from people the person wrote to", () => {
  it.each(["imported before the agree", "organized from its first letter, a few at a time"] as const)(
    "never leave the Inbox when a mailbox is first organized: %s", async (order) => {
      const user = `known-${randomUUID()}@trafficflow.test`;
      const from = (who: string, n: number): Letter => ({ from: who, to: user, subject: `${who.split(" ")[0]} ${n}`, daysAgo: n });
      await put(user, [
        // The letter to Anna is the oldest of everything, so a paged import reads it last.
        { folder: "Sent", from: user, to: "anna@people.example", cc: "ben@people.example", subject: "To Anna", daysAgo: 200 },
        ...Array.from({ length: 6 }, (_, n): Letter => ({ folder: "Sent", from: user, to: user, subject: `Note ${n}`, daysAgo: 100 - n })),
        ...[40, 9, 2].map((n) => from(ANNA, n)), from("Ben <ben@people.example>", 3), ...[30, 1].map((n) => from(CLARA, n)),
      ]);
      const before = await places(user);
      const d = await launch(user, order.startsWith("imported before") ? {} : { batch: 4, joins: true });
      if (order.startsWith("imported before")) {
        await d.sidecar.syncUntilQuiet();
        await agree(d);
      }
      expect(await untilIn(d, user, "Clara 1", "ohmail/Screener"), "CONTROL: a stranger waits").toBe("ohmail/Screener");
      await d.sidecar.syncUntilQuiet();
      const after = await places(user);
      const known = Object.keys(before).filter((s) => !s.startsWith("Clara"));
      expect(known).toHaveLength(4);
      for (const s of known) expect(after[s], s).toBe(before[s]);
      expect(after["Clara 30"]?.split(" ")[0]).toBe("ohmail/Screener");
      // The store, and so History, Search and the counts, say what the mail server says.
      for (const [s, at] of Object.entries(after)) expect((await desired(d))[s], s).toBe(at.split(" ")[0]);
    });

  it("come back once the person writes to somebody who was held, except where the person put one", async () => {
    const user = `known-${randomUUID()}@trafficflow.test`;
    await put(user, [
      { from: ANNA, to: user, subject: "Anna 1", daysAgo: 2 }, { from: ANNA, to: user, subject: "Anna 2", daysAgo: 1 },
      { from: ANNA, to: user, subject: "Anna, kept waiting", daysAgo: 3 }, { from: CLARA, to: user, subject: "Clara 1", daysAgo: 1 },
    ]);
    const d = await launch(user);
    await d.sidecar.syncUntilQuiet();
    await agree(d);
    for (const s of ["Anna 1", "Anna 2", "Anna, kept waiting", "Clara 1"]) expect(await untilIn(d, user, s, "ohmail/Screener")).toBe("ohmail/Screener");
    // Another mail program: one letter taken out and put back into the Screener by hand, and a letter to Anna.
    for (const [a, b] of [["ohmail/Screener", "INBOX"], ["INBOX", "ohmail/Screener"]] as const) {
      await onServer(user, async (c) => {
        const lock = await c.getMailboxLock(a);
        try { await c.messageMove({ subject: "kept waiting" }, b); } finally { lock.release(); }
      });
      await d.sidecar.syncUntilQuiet();
    }
    await put(user, [{ folder: "Sent", from: user, to: "anna@people.example", subject: "To Anna", daysAgo: 0 }]);

    expect(await untilIn(d, user, "Anna 1", "INBOX")).toBe("INBOX");
    const once = await places(user);
    await d.sidecar.syncUntilQuiet();
    const after = await places(user);
    expect(after["Anna 2"]?.split(" ")[0]).toBe("INBOX");
    expect([after["Anna 1"], after["Anna 2"]], "moved once").toEqual([once["Anna 1"], once["Anna 2"]]);
    expect(after["Anna, kept waiting"]?.split(" ")[0], "the person put it there").toBe("ohmail/Screener");
    expect(after["Clara 1"]?.split(" ")[0], "CONTROL: a stranger waits").toBe("ohmail/Screener");
  });
});
