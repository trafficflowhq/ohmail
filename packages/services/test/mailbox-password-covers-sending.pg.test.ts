import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { accounts, mailboxCredentials, mailboxes, sessions, users } from "@trafficflow/db";
import { realPgAvailable } from "@trafficflow/db/testing";
import { StaticKeyProvider, type KeyProvider } from "@trafficflow/core";
import { dbFor, decryptCredential, makeMailboxService, type ServiceContext } from "@trafficflow/services";
import { runtimePg } from "../../../test/support/runtime-pg.js";

/**
 * A NEW PASSWORD IS FOR RECEIVING AND SENDING, on real Postgres as the API's own role. A mailbox connected with one
 * password holds it twice, once per server. The hosted edit asks for both to be exchanged; what any hosted password
 * change rests on is read once, before anything is dialled, and a mailbox that moved or a session that ended meanwhile
 * leaves everything as it is. Nobody else's edit changes.
 */
const PG_UP = await realPgAvailable();
const api = runtimePg(PG_UP);
const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 9), 1);
const [OLD, NEW, OTHER] = ["old", "new", "other"].map((w) => `${w}-${randomUUID()}`) as [string, string, string];
const SMTP = { host: "smtp.brightloom.example", port: 465, secure: true };
const KEPT_AT = new Date(Date.UTC(2026, 11, 14, 12));

type Leg = "imap" | "smtp";
interface Script {
  smtpPass?: string; refuseSmtp?: boolean;
  /** Runs while that server is being tried, or while the stored passwords are being read. */
  during?: Partial<Record<Leg | "reading", () => Promise<void>>>;
}

async function world(script: Script = {}) {
  const [a] = await api.fixtures.insert(accounts).values({ name: "Brightloom" }).returning();
  const address = `studio-${randomUUID().slice(0, 8)}@brightloom.example`;
  const imap = { host: "imap.brightloom.example", port: 993, secure: true, user: address };
  const [u] = await api.fixtures.insert(users).values({ accountId: a!.id, email: address }).returning();
  const [session] = await api.fixtures.insert(sessions).values({
    accountId: a!.id, userId: u!.id, familyId: randomUUID(), accessExpiresAt: KEPT_AT, refreshExpiresAt: KEPT_AT,
  }).returning();
  const ctx: ServiceContext = {
    db: dbFor(api.db, a!.id), accountId: a!.id, userId: u!.id, sessionId: session!.id, now: () => KEPT_AT, requestId: randomUUID(),
  };
  const dials: Array<[Leg, string, string]> = [];
  /** The servers a dial may give the password to without encryption, as it was asked. */
  const inTheClear: Leg[] = [];
  const once = async (what: Leg | "reading") => {
    const act = script.during?.[what];
    if (script.during) delete script.during[what];
    await act?.();
  };
  let live = false;
  const kp: KeyProvider = Object.assign(Object.create(KP) as KeyProvider, {
    decrypt: async (...args: Parameters<KeyProvider["decrypt"]>) => {
      if (live) await once("reading");
      return KP.decrypt(...args);
    },
  });
  const svc = makeMailboxService({ keyProvider: kp, allowance: async () => { /* unmetered here */ } });
  const probe = async (p: { imap: { host: string; pass?: string; allowInsecure?: boolean } }) => {
    if (p.imap.allowInsecure) inTheClear.push("imap");
    dials.push(["imap", p.imap.host, p.imap.pass!]);
    if (live) await once("imap");
    return { verdict: "ok" as const };
  };
  const smtpProbe = async (p: { smtp: { host: string; pass?: string; allowInsecure?: boolean } }) => {
    if (p.smtp.allowInsecure) inTheClear.push("smtp");
    dials.push(["smtp", p.smtp.host, p.smtp.pass!]);
    if (live) await once("smtp");
    return live && script.refuseSmtp ? { verdict: "refuse" as const, code: "auth" as const } : { verdict: "ok" as const };
  };
  const made = await svc.create(ctx, {
    provider: "gmail", address, imap: { ...imap, pass: OLD }, smtp: { ...SMTP, ...(script.smtpPass ? { pass: script.smtpPass } : {}) },
  }, { probe, smtpProbe } as never);
  await api.fixtures.update(mailboxes).set({ status: "error", errorCode: "auth", failedAt: new Date(0) }).where(eq(mailboxes.id, made.id));
  dials.length = 0;
  live = true;
  const row = async (leg: Leg) => (await api.fixtures.select().from(mailboxCredentials)
    .where(and(eq(mailboxCredentials.mailboxId, made.id), eq(mailboxCredentials.transport, leg))))[0];
  const secrets = async () => Promise.all((["imap", "smtp"] as const).map(async (leg) => {
    const r = await row(leg);
    return r ? decryptCredential(KP, r as never) : null;
  }));
  const status = async () => (await api.fixtures.select({ s: mailboxes.status }).from(mailboxes).where(eq(mailboxes.id, made.id)))[0]!.s;
  /** Somebody else's edit, committed by the time this returns. */
  const elsewhere = async (leg: Leg, over: { pass?: string; meta?: object }) => {
    const r = (await row(leg))!;
    const { ciphertext, keyVersion } = over.pass === undefined ? { ciphertext: r.secretEnc, keyVersion: r.keyVersion } : await KP.encrypt(over.pass);
    await api.fixtures.update(mailboxCredentials)
      .set({ secretEnc: ciphertext, keyVersion, meta: { ...(r.meta as object), ...over.meta } })
      .where(and(eq(mailboxCredentials.mailboxId, made.id), eq(mailboxCredentials.transport, leg)));
  };
  /** A sign-out as the desktop makes it: both secrets go, and where the servers are stays. */
  const signOut = async () => {
    await api.fixtures.delete(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, made.id));
    await api.fixtures.update(mailboxes)
      .set({ signedOutAt: KEPT_AT, signedOutMeta: { imap, smtp: { ...SMTP, user: address } } }).where(eq(mailboxes.id, made.id));
  };
  /** The person signs out of ohmail in the tab that asked. */
  const endSession = async () => {
    await api.fixtures.update(sessions).set({ revokedAt: KEPT_AT }).where(eq(sessions.id, session!.id));
  };
  const change = (patch: object, opts: object = { probe, smtpProbe, sendingToo: true }, over: Partial<ServiceContext> = {}) =>
    svc.update({ ...ctx, ...over }, made.id, patch, opts as never);
  return { imap, dials, inTheClear, secrets, status, elsewhere, signOut, endSession, row, change, probe, smtpProbe, during: (d: Script["during"]) => { script.during = d; } };
}

describe.skipIf(!PG_UP)("a mailbox's new password, where the edit asks for the sending one too", () => {
  it("is tried on both servers and replaces both", async () => {
    const w = await world();
    await w.change({ imap: { pass: NEW } });
    expect(w.dials).toEqual([["imap", w.imap.host, NEW], ["smtp", SMTP.host, NEW]]);
    expect([await w.secrets(), await w.status()]).toEqual([[NEW, NEW], "connected"]);
  });

  it("reaches the outgoing server too where the incoming one is allowed to have no encryption, and that permission stays there", async () => {
    const w = await world();
    await w.change({ imap: { pass: NEW, allowInsecure: true } });
    expect(w.dials).toEqual([["imap", w.imap.host, NEW], ["smtp", SMTP.host, NEW]]);
    expect(w.inTheClear, "the outgoing server was given the incoming one's permission").toEqual(["imap"]);
    expect([await w.secrets(), await w.status()]).toEqual([[NEW, NEW], "connected"]);
  });

  it("replaces neither while the outgoing server refuses it", async () => {
    const w = await world({ refuseSmtp: true });
    await expect(w.change({ imap: { pass: NEW } })).rejects.toMatchObject({ code: "mailbox_probe_failed", details: { transport: "smtp" } });
    expect([await w.secrets(), await w.status()]).toEqual([[OLD, OLD], "error"]);
  });

  it("leaves an outgoing password of its own alone, and so does an edit that moves the incoming server", async () => {
    const own = await world({ smtpPass: OTHER });
    await own.change({ imap: { pass: NEW } });
    expect(own.dials.map(([leg]) => leg)).toEqual(["imap"]);
    expect(await own.secrets()).toEqual([NEW, OTHER]);
    const moved = await world();
    await moved.change({ imap: { pass: NEW, host: "imap.elsewhere.example" } });
    expect(moved.dials.map(([leg]) => leg)).toEqual(["imap"]);
    expect(await moved.secrets()).toEqual([NEW, OLD]);
  });

  it("an edit that names the outgoing server itself is taken as it says", async () => {
    const w = await world();
    await w.change({ imap: { pass: NEW }, smtp: { pass: OTHER } });
    expect(await w.secrets()).toEqual([NEW, OTHER]);
  });

  it("never reaches an outgoing server that another edit put there meanwhile, and leaves that edit standing", async () => {
    for (const when of ["reading", "imap", "smtp"] as const) {
      const w = await world();
      w.during({ [when]: () => w.elsewhere("smtp", { pass: OTHER, meta: { host: "smtp.elsewhere.example" } }) });
      await expect(w.change({ imap: { pass: NEW } }), when).rejects.toMatchObject({ code: "mailbox_config_changed", details: { transport: "smtp" } });
      expect(w.dials.filter(([, host]) => host === "smtp.elsewhere.example"), when).toEqual([]);
      expect(await w.secrets(), when).toEqual([OLD, OTHER]);
      expect([(await w.row("smtp"))!.meta, await w.status()], when).toMatchObject([{ host: "smtp.elsewhere.example" }, "error"]);
    }
  });

  it("writes nothing over a password that changed meanwhile, on either server, though the servers are the same", async () => {
    for (const leg of ["imap", "smtp"] as const) {
      const w = await world();
      w.during({ smtp: () => w.elsewhere(leg, { pass: OTHER }) });
      await expect(w.change({ imap: { pass: NEW } }), leg).rejects.toMatchObject({ code: "mailbox_config_changed", details: { transport: leg } });
      expect(await w.secrets(), leg).toEqual(leg === "imap" ? [OTHER, OLD] : [OLD, OTHER]);
    }
  });

  it("stores nothing for a mailbox signed out meanwhile, whenever that was and however many passwords it keeps", async () => {
    for (const smtpPass of [undefined, OTHER]) {
      for (const when of ["reading", "imap", ...(smtpPass ? [] : ["smtp" as const])] as const) {
        const w = await world({ ...(smtpPass ? { smtpPass } : {}) });
        w.during({ [when]: w.signOut });
        await expect(w.change({ imap: { pass: NEW } }), when).rejects.toMatchObject({ code: "signed_out" });
        expect([await w.secrets(), await w.status()], when).toEqual([[null, null], "error"]);
      }
    }
  });

  it("does not part two passwords that became one while they were being compared", async () => {
    for (const when of ["reading", "imap"] as const) {
      const w = await world({ smtpPass: OTHER });
      w.during({ [when]: () => w.elsewhere("smtp", { pass: OLD }) });
      await expect(w.change({ imap: { pass: NEW } }), when).rejects.toMatchObject({ code: "mailbox_config_changed", details: { transport: "smtp" } });
      expect([await w.secrets(), await w.status()], when).toEqual([[OLD, OLD], "error"]);
    }
  });

  it("stores nothing once the session that asked has ended, whenever that was and however many passwords it keeps", async () => {
    for (const smtpPass of [undefined, OTHER]) {
      for (const when of ["reading", "imap", ...(smtpPass ? [] : ["smtp" as const])] as const) {
        const w = await world({ ...(smtpPass ? { smtpPass } : {}) });
        w.during({ [when]: w.endSession });
        await expect(w.change({ imap: { pass: NEW } }), when).rejects.toMatchObject({ code: "unauthorized", httpStatus: 401 });
        expect([await w.secrets(), await w.status()], when).toEqual([[OLD, smtpPass ?? OLD], "error"]);
      }
    }
    const nobody = await world();
    await expect(nobody.change({ imap: { pass: NEW } }, undefined, { sessionId: null })).rejects.toMatchObject({ httpStatus: 401 });
    expect(await nobody.secrets()).toEqual([OLD, OLD]);
  });

  it("dials the servers this edit was decided on, also where it names both passwords itself", async () => {
    const w = await world({ smtpPass: OTHER });
    w.during({ imap: () => w.elsewhere("smtp", { pass: OTHER, meta: { host: "smtp.elsewhere.example" } }) });
    await expect(w.change({ imap: { pass: NEW }, smtp: { pass: NEW } })).rejects.toMatchObject({ code: "mailbox_config_changed" });
    expect(w.dials.map(([, host]) => host)).toEqual([w.imap.host, SMTP.host]);
    expect(await w.secrets()).toEqual([OLD, OTHER]);
  });
});

describe.skipIf(!PG_UP)("every other edit of a password", () => {
  it("changes the incoming one alone, dials nothing else and reads no stored password", async () => {
    for (const probes of ["both", "incoming"] as const) {
      const w = await world({ refuseSmtp: true });
      let read = 0;
      w.during({ reading: async () => { read += 1; } });
      await w.change({ imap: { pass: NEW } }, { probe: w.probe, ...(probes === "both" ? { smtpProbe: w.smtpProbe } : {}) }, { sessionId: null });
      expect(w.dials, probes).toEqual([["imap", w.imap.host, NEW]]);
      expect(await w.secrets(), probes).toEqual([NEW, OLD]);
      expect(read, probes).toBe(0);
    }
  });

  it("asked without a way to try the outgoing server, it stores nothing there it could not try", async () => {
    const w = await world();
    await w.change({ imap: { pass: NEW } }, { probe: w.probe, sendingToo: true });
    expect(await w.secrets()).toEqual([NEW, OLD]);
  });
});
