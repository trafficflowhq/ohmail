import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImapFlow } from "imapflow";

import { ImapAdapter } from "../../src/adapters/imap.js";
import type { ImapConfig } from "../../src/adapters/imap-types.js";
import {
  LeaseUnavailableError, META_CLEANUP_REFUSALS_MAX, claimRenewAfterMs, runLeaseGate, type LeaseSelf,
} from "../../src/adapters/organizer-lease.js";
import { makeProfileDoc, writeOrganizerProfile } from "../../src/adapters/organizer-profile.js";
import { CONDSTORE_HOST, CONDSTORE_PORT, greenmailConfig, probeCondstore } from "./_imapenv.js";
import { metaRelay, type MetaRelay, type MetaRelayOptions } from "./_meta-relay.js";

/**
 * WHAT ANOTHER MAIL APP FINDS IN `ohmail/_meta`, on real servers: GreenMail (delimiter `.`) and
 * Dovecot (delimiter `/`), each direct and through a relay that takes UIDPLUS away. An independent
 * connection straight to the server counts the folder after the product's own gate and settings
 * writes ran: one claim and one settings message, a folder nobody is subscribed to, and a named
 * refusal where the server takes no delete.
 */

vi.setConfig({ testTimeout: 60_000 });

/* A short window, on the real clock: the server stamps every claim itself, so a stepped clock
   would read as a wrong one. Sixteen seconds renews at four; the server's stamp is whole seconds,
   so two renewals are at least three seconds apart. */
const STALE_MS = 16_000;
const RENEWALS_APART_MS = claimRenewAfterMs(STALE_MS) - 1_000;
const GATE_GAP_MS = 500;
const GATES = 12;

function dovecotConfig(): ImapConfig {
  return {
    host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false,
    auth: { user: `t-${randomUUID()}@trafficflow.test`, pass: "testpass-password" },
  };
}

const CONDSTORE = await probeCondstore();
const SERVERS = [
  { name: "GreenMail", config: greenmailConfig, enabled: true, why: "" },
  { name: "Dovecot", config: dovecotConfig, enabled: CONDSTORE.ok, why: CONDSTORE.ok ? "" : CONDSTORE.why },
];
const VARIANTS: Array<{ name: string; relay: MetaRelayOptions | null }> = [
  { name: "UIDPLUS", relay: null },
  { name: "no UIDPLUS", relay: { stripUidplus: true } },
];

const open: Array<{ close: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const c of open.splice(0).reverse()) await c.close().catch(() => { /* already down */ });
});

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

/** A fresh connection straight to the server for every reading: it sees what a mail app would. */
async function witness<T>(cfg: ImapConfig, read: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
  await c.connect();
  try {
    return await read(c);
  } finally {
    await c.logout().catch(() => c.close());
  }
}

const metaRow = async (c: ImapFlow) => (await c.list()).find((f) => /(^|[./])ohmail[./]_meta$/.test(f.path));

interface FolderReading { delimiter: string; subscribed: boolean; claims: number; settings: number; other: number; uidNext: number }

async function readFolder(cfg: ImapConfig): Promise<FolderReading> {
  return witness(cfg, async (c) => {
    const row = await metaRow(c);
    if (row === undefined) throw new Error("ohmail/_meta is not on the server");
    const st = await c.status(row.path, { messages: true, uidNext: true });
    const out = { delimiter: row.delimiter, subscribed: row.subscribed === true, claims: 0, settings: 0, other: 0, uidNext: st.uidNext ?? -1 };
    const lock = await c.getMailboxLock(row.path);
    try {
      if ((st.messages ?? 0) === 0) return out;
      for await (const m of c.fetch("1:*", { uid: true, headers: ["X-Ohmail-Lease", "X-Ohmail-Profile"] }, { uid: false })) {
        const h = m.headers?.toString("utf8") ?? "";
        if (/^X-Ohmail-Lease:\s*1\s*$/mi.test(h)) out.claims += 1;
        else if (/^X-Ohmail-Profile:\s*1\s*$/mi.test(h)) out.settings += 1;
        else out.other += 1;
      }
    } finally {
      lock.release();
    }
    return out;
  });
}

for (const server of SERVERS) {
  if (!server.enabled) {
    console.warn(`\n[condstore] SKIPPING the housekeeping folder against ${server.name} — ${server.why}\n`);
    describe(`the housekeeping folder on the wire (${server.name})`, () => {
      it.skip(`NOT RUN — ${server.why}`, () => { /* the name is the report */ });
    });
    continue;
  }

  for (const variant of VARIANTS) {
    describe(`the housekeeping folder on the wire (${server.name}, ${variant.name})`, () => {
      /** One organizer on its own login, behind the variant's relay, its nonce carried as a host carries it. */
      async function organizer(extra: MetaRelayOptions = {}) {
        const cfg = server.config();
        const modes = { ...(variant.relay ?? {}), ...extra };
        let relay: MetaRelay | null = null;
        let at = cfg;
        if (Object.keys(modes).length > 0) {
          relay = await metaRelay({ host: cfg.host, port: cfg.port }, modes);
          open.push(relay);
          at = { ...cfg, host: "127.0.0.1", port: relay.port };
        }
        const adapter = new ImapAdapter(at);
        await adapter.connect();
        open.push(adapter);
        const id = { installId: `install-${randomUUID()}`, mailboxId: `mb-${randomUUID()}` };
        const self: LeaseSelf = { installId: id.installId, kind: "local", displayName: "a desktop", lastNonce: null, mintedNonces: [] };
        const gate = async (opts: { hold?: boolean } = {}): Promise<string> => {
          try {
            const r = await runLeaseGate({
              io: adapter.leaseIo(id), self, now: new Date(), capabilities: ["requests"], staleAfterMs: STALE_MS,
              ...(opts.hold === false ? {} : { renewAfterMs: claimRenewAfterMs(STALE_MS) }),
              onNonceMinted: (n) => { self.mintedNonces = [...(self.mintedNonces ?? []), n]; },
            });
            if (r.nonce !== null) self.lastNonce = r.nonce;
            await r.stamp;
            return r.verdict.verdict;
          } catch (err) {
            if (err instanceof LeaseUnavailableError) return err.op;
            throw err;
          }
        };
        return { cfg, adapter, id, gate, relay };
      }

      it("twelve gates and five settings writes leave one claim and one settings message", async () => {
        const { cfg, adapter, id, gate, relay } = await organizer();
        expect(await gate()).toBe("organize");
        const start = await readFolder(cfg);
        const began = Date.now();
        for (let i = 1; i < GATES; i++) {
          await sleep(GATE_GAP_MS);
          expect(await gate(), `gate ${i + 1}`).toBe("organize");
        }
        const tookMs = Date.now() - began;
        const gated = await readFolder(cfg);
        const renewals = gated.uidNext - start.uidNext;
        for (let i = 1; i <= 5; i++) {
          const doc = makeProfileDoc(
            { screener: [], rules: [], notifyRules: [], awayResponder: null, tagNames: [`w${i}`], signature: null },
            { updatedAt: new Date(Date.UTC(2026, 11, 1, 10, i, 0)), producer: { kind: "desktop", version: "test" }, preferences: {} },
          );
          await writeOrganizerProfile({ io: adapter.profileIo(id), doc, installId: id.installId });
        }
        const end = await readFolder(cfg);
        console.log(`MEASURE ${server.name} ${variant.name}: delimiter ${JSON.stringify(end.delimiter)}; ${GATES} gates in `
          + `${tookMs} ms renewed the claim ${renewals} times; folder ${JSON.stringify(end)}`
          + (relay === null ? "" : `; UIDPLUS rewrites ${relay.uidplusStripped}`));

        if (relay !== null) expect(relay.uidplusStripped, "the relay never took UIDPLUS away").toBeGreaterThan(0);
        expect(gated, "after the gates").toMatchObject({ claims: 1, settings: 0, other: 0, subscribed: false });
        expect(end, "after the settings writes").toMatchObject({ claims: 1, settings: 1, other: 0, subscribed: false });
        // The tenure's first renewal, then at most one per bound. Every gate renewing reads GATES - 1.
        expect(renewals, "the claim was renewed more often than its bound").toBeLessThanOrEqual(2 + Math.floor(tookMs / RENEWALS_APART_MS));
        expect(renewals, "a claim was written at every gate").toBeLessThan(GATES - 1);
        expect(renewals, "the claim was never renewed").toBeGreaterThanOrEqual(2);
      });

      it("a folder found subscribed ends unsubscribed at the next gate", async () => {
        const { cfg, gate } = await organizer();
        expect(await gate()).toBe("organize");
        expect((await readFolder(cfg)).subscribed, "the folder was created subscribed").toBe(false);
        await witness(cfg, async (c) => { await c.mailboxSubscribe((await metaRow(c))!.path); });
        expect((await readFolder(cfg)).subscribed, "CONTROL: the witness cannot see a subscription").toBe(true);
        expect(await gate()).toBe("organize");
        expect((await readFolder(cfg)).subscribed).toBe(false);
      });

      it("a server that refuses the delete is named meta_undeletable and gets no more claims", async () => {
        const { cfg, gate, relay } = await organizer({ refuseExpunge: true });
        const verdicts: string[] = [];
        for (let i = 0; i <= META_CLEANUP_REFUSALS_MAX; i++) verdicts.push(await gate({ hold: false }));
        expect(verdicts, "each refused cleanup still organizes").toEqual(verdicts.map(() => "organize"));
        const piled = await readFolder(cfg);
        expect(piled.claims, "one claim per refused cleanup").toBe(1 + META_CLEANUP_REFUSALS_MAX);

        expect(await gate({ hold: false })).toBe("meta_undeletable");
        expect(await gate({ hold: false })).toBe("meta_undeletable");
        expect(relay!.expungesRefused, "the relay never refused an EXPUNGE").toBeGreaterThan(0);
        expect((await readFolder(cfg)).uidNext, "a blocked install kept appending").toBe(piled.uidNext);

        relay!.heal("refuseExpunge");
        expect(await gate({ hold: false })).toBe("organize");
        expect(await gate({ hold: false })).toBe("organize");
        expect((await readFolder(cfg)).claims, "healed, the copies go").toBe(1);
      });
    });
  }
}
