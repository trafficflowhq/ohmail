import { afterEach, describe, expect, it } from "vitest";
import { mailboxes } from "@trafficflow/db";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld } from "../src/identity.js";
import { freshDataDir } from "./_datadir.js";
import { tearDown } from "./_teardown.js";

/** What a phone's own form was told of the sender name reaches its mailbox row as a decision, none included. */
const OWN = "ada@lichtgrat.example";
const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [], close: opens, remove: dirs }));
const day = (n: number) => new Date(Date.UTC(2026, 7, n));

async function store() {
  const dataDir = await freshDataDir("ohmail-seed-sender-name-");
  dirs.push(dataDir);
  const opened = await openLocalDb(dataDir);
  opens.push(opened);
  const row = async () => (await opened.db.select().from(mailboxes))[0]!;
  return { db: opened.db, row };
}

describe("the seed's sender name", () => {
  it("a blank at setup is stored as none, decided", async () => {
    const { db, row } = await store();
    await ensureLocalWorld(db, { address: OWN, senderName: null, now: day(1) });
    expect(await row()).toMatchObject({ displayName: null, senderNameDecidedAt: day(1) });
  });

  it("a mailbox set up again takes what the form says now; a plain start changes nothing", async () => {
    const { db, row } = await store();
    await ensureLocalWorld(db, { address: OWN, senderName: "Ada Lovelace", now: day(1) });
    await ensureLocalWorld(db, { address: OWN, now: day(2) });
    expect(await row()).toMatchObject({ displayName: "Ada Lovelace", senderNameDecidedAt: day(1) });
    await ensureLocalWorld(db, { address: OWN, senderName: null, now: day(3) });
    expect(await row()).toMatchObject({ displayName: null, senderNameDecidedAt: day(3) });
  });

  it("a name from the install's settings is nobody's decision", async () => {
    const { db, row } = await store();
    await ensureLocalWorld(db, { address: OWN, displayName: "Studio", now: day(1) });
    expect(await row()).toMatchObject({ displayName: "Studio", senderNameDecidedAt: null });
  });
});
