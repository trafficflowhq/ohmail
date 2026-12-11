import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  accounts, folderState, mailboxes, messages, needsActionLetters, recordNeedsActionAnswer, resolveNeedsAction,
  setNeedsAction, turnNeedsActionOff,
} from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { materializeMessages } from "../src/dto/materialize.js";

/**
 * NEEDS ACTION ON THE WIRE (`MessageDTO.needsAction`), on real Postgres: a lift travels with its letter only
 * while the letter stays where it was lifted from. Deleted, marked as spam, archived or filed elsewhere, every
 * device's next record carries no lift, whatever path moved it; moved back, it stands again.
 */

const PG_UP = await realPgAvailable();

let owned: OwnedDb;
let db: OwnedDb["db"];

async function liftedInNews() {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `nadto-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `nadto-${accountId.slice(0, 8)}@home.example`,
  }).returning();
  const folder = "ohmail/News";
  const [m] = await db.insert(messages).values({
    accountId, mailboxId: mb!.id, bodyHash: randomUUID(), dedupKey: `nadto:${randomUUID()}`,
    subject: "Your payment failed", fromAddress: "billing@paperbird.example", snippet: "",
    nativeLocator: { folder, ref: "1:1" },
  }).returning();
  await db.insert(folderState).values({
    messageId: m!.id, accountId, desiredFolder: folder, observedFolder: folder,
    lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
  });
  await db.insert(needsActionLetters).values({ accountId, messageId: m!.id, domain: "paperbird.example", verdict: "pending" });
  await recordNeedsActionAnswer(db as never, {
    accountId, messageId: m!.id, yes: true, reason: "Update the card", deadline: "2026-12-18", place: folder,
  });
  return { accountId, id: m!.id };
}

const moveTo = (id: string, folder: string) =>
  db.update(folderState).set({ desiredFolder: folder, observedFolder: folder }).where(eq(folderState.messageId, id));

const dtoOf = async (accountId: string, id: string) => (await materializeMessages(db, accountId, [id])).get(id)!;

describe.skipIf(!PG_UP)("MessageDTO.needsAction on real Postgres", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => {
    await owned?.close();
  });

  it("carries the lift and its place while the letter stays where it was lifted from", async () => {
    const w = await liftedInNews();
    const [row] = await db.select({ openedAt: needsActionLetters.openedAt }).from(needsActionLetters)
      .where(eq(needsActionLetters.messageId, w.id));
    // With the stamp of this opening, so a device that settled an earlier one shows it again.
    expect((await dtoOf(w.accountId, w.id)).needsAction).toEqual({
      reason: "Update the card", deadline: "2026-12-18", place: "ohmail/News", openedAt: row!.openedAt!.toISOString(),
    });
  });

  it("carries none once the letter is deleted, marked as spam, archived or filed elsewhere, and again once back", async () => {
    const w = await liftedInNews();
    for (const folder of ["Trash", "Junk", "ohmail/Quarantine", "Archive", "Projects/Paperbird", "INBOX"]) {
      await moveTo(w.id, folder);
      expect((await dtoOf(w.accountId, w.id)).needsAction, folder).toBeUndefined();
    }
    await moveTo(w.id, "ohmail/News");
    expect((await dtoOf(w.accountId, w.id)).needsAction?.reason).toBe("Update the card");
  });

  it("a Done letter still carries its lift: it stays in Action, read, under Earlier", async () => {
    const w = await liftedInNews();
    await resolveNeedsAction(db as never, w.accountId, w.id, "done");
    expect((await dtoOf(w.accountId, w.id)).needsAction?.reason).toBe("Update the card");
  });

  it("Not action, a move to its own place and Off leave no lift on the record", async () => {
    for (const close of ["not_action", "moved", "off"] as const) {
      const w = await liftedInNews();
      if (close === "off") await turnNeedsActionOff(db as never, w.accountId);
      else await resolveNeedsAction(db as never, w.accountId, w.id, close);
      expect((await dtoOf(w.accountId, w.id)).needsAction, close).toBeUndefined();
    }
  });

  it("the view rule never reads the switch: a lift stands while Action is off until Off closes it", async () => {
    const w = await liftedInNews();
    await setNeedsAction(db as never, w.accountId, false);
    expect((await dtoOf(w.accountId, w.id)).needsAction?.reason).toBe("Update the card");
  });
});
