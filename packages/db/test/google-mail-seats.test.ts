import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxCredentials, mailboxes } from "@trafficflow/db";
import { authEvents, googleMailSignInsUsed, pruneAuthEvents, recordGoogleMailSignIn } from "@trafficflow/db/cloud";

const EVENT = "google_mail_seat:v1:" + "b".repeat(32);

describe("Gmail sign-in seats", () => {
  it("writes one live seat event for repeated grants of the same address", async () => {
    const db = await makeTestDb();
    const [account] = await db.insert(accounts).values({ name: "seat-dedup" }).returning({ id: accounts.id });
    const keys = { deriveSubkey: () => Buffer.alloc(32, 4), currentKeyVersion: () => 1 };
    await db.transaction(async (tx) => {
      await recordGoogleMailSignIn(tx, account!.id, "repeat@gmail.example", new Date("2026-12-02T00:00:00Z"), undefined, keys);
    });
    await db.transaction(async (tx) => {
      await recordGoogleMailSignIn(tx, account!.id, "REPEAT@gmail.example", new Date("2026-12-02T00:01:00Z"), undefined, keys);
    });
    const rows = await db.select().from(authEvents).where(eq(authEvents.accountId, account!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event).toMatch(/^google_mail_seat:v1:[0-9a-f]{32}$/);
  });

  it("keeps one seat across a loaded key rotation and re-grant", async () => {
    const db = await makeTestDb();
    const [account] = await db.insert(accounts).values({ name: "seat-rotation" }).returning({ id: accounts.id });
    let active = 1;
    const ring = {
      deriveSubkey: () => Buffer.alloc(32, active), currentKeyVersion: () => active,
      deriveSubkeyForVersion: (version: number) => Buffer.alloc(32, version),
      loadedKeyVersions: () => [1, 2] as const,
    };
    await db.transaction(async (tx) => {
      await recordGoogleMailSignIn(tx, account!.id, "rotate@gmail.example", new Date("2026-12-02T00:00:00Z"), undefined, ring);
    });
    active = 2;
    await db.transaction(async (tx) => {
      await recordGoogleMailSignIn(tx, account!.id, "ROTATE@gmail.example", new Date("2026-12-02T00:01:00Z"), undefined, ring);
    });
    expect(await db.select().from(authEvents).where(eq(authEvents.accountId, account!.id))).toHaveLength(1);
    expect(await googleMailSignInsUsed(db, ring)).toBe(1);
  });

  it("counts stored OAuth credentials and retained grant events, not authKind alone", async () => {
    const db = await makeTestDb();
    const [account] = await db.insert(accounts).values({ name: "seat-count" }).returning({ id: accounts.id });
    const [forged, real] = await db.insert(mailboxes).values([
      { accountId: account!.id, provider: "gmail", address: "forged@gmail.example", authKind: "oauth" },
      { accountId: account!.id, provider: "gmail", address: "real@gmail.example", authKind: "oauth" },
      { accountId: account!.id, provider: "gmail", address: "password@gmail.example", authKind: "password" },
    ]).returning({ id: mailboxes.id });
    await db.insert(mailboxCredentials).values({
      mailboxId: real!.id, accountId: account!.id, transport: "imap", secretEnc: "sealed", keyVersion: 1,
      meta: { authType: "oauth2" },
    });
    expect(await googleMailSignInsUsed(db)).toBe(1);

    await db.insert(authEvents).values({ accountId: account!.id, event: EVENT });
    expect(await googleMailSignInsUsed(db)).toBe(2);
    expect(await db.select().from(mailboxes).where(eq(mailboxes.id, forged!.id))).toHaveLength(1);

    await db.update(authEvents).set({ at: new Date(0) }).where(eq(authEvents.event, EVENT));
    expect(await pruneAuthEvents(db, new Date("2026-01-01T00:00:00.000Z"), 1)).toBe(0);
    expect(await googleMailSignInsUsed(db)).toBe(2);
  });
});
