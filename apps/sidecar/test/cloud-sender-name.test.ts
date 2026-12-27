import type { MailboxDTO, SyncChange, SyncResponse } from "@ohmail/wire";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { mailboxes, users } from "@trafficflow/db";
import { createCloudSidecar, type CloudSidecar } from "../src/cloud-engine.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { tearDown } from "./_teardown.js";

/**
 * WHAT WAS DECIDED ABOUT A MAILBOX'S SENDER NAME REACHES A DESKTOP PAIRED TO THE ACCOUNT, as the server says it: the
 * decision with its time, and the one question where the server still asks it. The mirror's own store decides nothing.
 */
const A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWN = "me@ohmail.test";
const NAME = "Mila Brunner";
const DECIDED = new Date(Date.UTC(2026, 7, 28, 12)).toISOString();

const sidecars: CloudSidecar[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [sidecars], close: [], remove: dirs }));

const emptyPage = (): SyncResponse => ({
  changes: { creates: [] as SyncChange[], updates: [], moves: [], deletes: [] },
  cursor: "end", hasMore: false, serverTime: new Date().toISOString(),
});
const send = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

type Said = Partial<Pick<MailboxDTO, "displayName" | "senderNameOffer" | "senderNameDecidedAt">>;
const box = (said: Said): MailboxDTO => {
  const { senderNameDecidedAt: _unsaid, ...row } = hostedMailbox(A, OWN, { organizerRole: "organizer", displayName: null });
  return { ...row, ...said };
};

async function paired(first: Said) {
  const dataDir = await freshDataDir("ohmail-cloud-sender-name-");
  dirs.push(dataDir);
  let said = first;
  const posted: unknown[] = [];
  const sidecar = await createCloudSidecar({
    dataDir, cloudUrl: "https://cloud.test", address: OWN, tokens: { accessToken: "a", refreshToken: "r" },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith("/sender-name")) {
        posted.push(await new Request(url, init).json());
        said = { displayName: null, senderNameDecidedAt: DECIDED };
        return send(box(said));
      }
      if (url.pathname === "/mailboxes") return send(mailboxList([box(said)]));
      if (url.pathname.startsWith("/sync/snapshot")) return send({ asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 5000 } });
      if (url.pathname.startsWith("/sync")) return send(emptyPage());
      if (url.pathname.startsWith("/messages/bodies")) return send({ items: [], nextCursor: null });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch,
    pollIntervalMs: 3_600_000,
  });
  sidecars.push(sidecar);
  await sidecar.start();
  // The local user of this install carries a name of its own: it is nobody's answer about the account's mailbox.
  await sidecar.db.update(users).set({ displayName: "This Computer" });
  const ask = (path: string, init: RequestInit = {}) => sidecar.handle(new Request(`http://sidecar${path}`, {
    ...init, headers: { authorization: `Bearer ${sidecar.sessionToken}`, "content-type": "application/json" },
  }));
  const row = async () => ((await (await ask("/mailboxes")).json()).items as Record<string, unknown>[])[0]!;
  const stored = async () => (await sidecar.db.select().from(mailboxes).where(eq(mailboxes.id, A)))[0]!;
  return { ask, row, stored, posted };
}

describe("the account's sender-name decision on a paired desktop", () => {
  it("Leave it, answered on the web, is a decision here too: no question, and its time stands", { timeout: 30_000 }, async () => {
    const { row, stored } = await paired({ displayName: null, senderNameDecidedAt: DECIDED });
    expect(await row()).toMatchObject({ displayName: null, senderNameDecidedAt: DECIDED });
    expect(await row()).not.toHaveProperty("senderNameOffer");
    expect((await stored()).senderNameDecidedAt?.toISOString()).toBe(DECIDED);
  });

  it("offers the name the server offers, never one of this install's own", { timeout: 30_000 }, async () => {
    const { row } = await paired({ displayName: null, senderNameOffer: NAME });
    expect((await row()).senderNameOffer).toBe(NAME);
  });

  it("a server that says nothing of it is asked nothing about it", { timeout: 30_000 }, async () => {
    const { row } = await paired({ displayName: null });
    expect(await row()).not.toHaveProperty("senderNameOffer");
  });

  it("an answer given here goes to the account, and the question is over before the next refresh", { timeout: 30_000 }, async () => {
    const { ask, row, posted } = await paired({ displayName: null, senderNameOffer: NAME });
    expect((await ask(`/mailboxes/${A}/sender-name`, { method: "POST", body: JSON.stringify({ use: false }) })).status).toBe(200);
    expect(posted).toEqual([{ use: false }]);
    expect(await row()).not.toHaveProperty("senderNameOffer");
  });
});
