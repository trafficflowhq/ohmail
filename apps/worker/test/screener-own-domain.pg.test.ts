import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import type { ClassifierPort } from "@trafficflow/core";
import {
  accounts,
  accountSettings,
  folderState,
  mailboxes,
  messageInstances,
  messages,
  routingDecisions,
  rules,
  storeScreenerSuggestion,
  type Tx,
} from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { schema } from "@trafficflow/db/cloud";
import { brandDialect } from "@trafficflow/db/dialect";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { screenerActConsentFrom, screenerAutoActPass } from "@ohmail/organizer/screener-auto-act";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

const available = await realPgAvailable();

describe.skipIf(!available)("Automatic Screener suggestions", () => {
  it("stores Ohbox advice for an authenticated custom-domain colleague", async () => {
    await runMigrations(PG_TEST_URL);
    const client = postgres(PG_TEST_URL, { max: 3, onnotice: () => {} });
    const db = brandDialect(drizzle(client, { schema }), "pg") as unknown as Tx;
    try {
      const accountId = randomUUID();
      const optIn = new Date(Date.UTC(2026, 7, 1));
      const received = new Date(Date.UTC(2026, 7, 2));
      const folder = "ohmail/Screener";
      await db.insert(accounts).values({ id: accountId, name: "Workshop" });
      const [mailbox] = await db
        .insert(mailboxes)
        .values({
          accountId,
          provider: "imap",
          address: "reader" + "@workshop.invalid",
        })
        .returning({ id: mailboxes.id });
      const mailboxId = mailbox!.id;
      await db.insert(accountSettings).values({ accountId, autoSuggestAt: optIn });
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          mailboxId,
          bodyHash: "workshop",
          dedupKey: randomUUID(),
          fromAddress: "colleague" + "@workshop.invalid",
          authVerdict: "pass",
          subject: "Fwd: Trusted Partners meeting follow-up",
          snippet: "Can we go over this with the team on Thursday?",
          date: received,
          createdAt: received,
          nativeLocator: { folder, ref: "1:1" },
        })
        .returning({ id: messages.id });
      const messageId = message!.id;
      await db.insert(folderState).values({
        accountId,
        messageId,
        observedFolder: folder,
        desiredFolder: folder,
        lastSetBy: "us",
        reconcileStatus: "reconciled",
        conflict: false,
      });
      await db.insert(messageInstances).values({
        accountId,
        mailboxId,
        messageId,
        folder,
        uidvalidity: 1n,
        uid: 1,
        isPrimary: true,
      });
      const classifier: ClassifierPort = {
        classify: async () => ({
          destination: "ohmail/Quarantine",
          spam: true,
          confidence: 0.72,
          rationale: "Looks like cold outreach.",
        }),
      };
      const credits = fakeSpendPort();
      credits.exclusive();
      credits.budget(100);

      const result = await screenerAutoSuggestPass(db, {
        accountId,
        classifier,
        credits,
        now: () => received,
      });

      expect(result.bought).toBe(1);
      const [row] = await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, messageId));
      expect(row).toMatchObject({ destination: "INBOX", spam: false, confidence: 0.9, rationale: "" });
    } finally {
      await client.end();
    }
  }, 90_000);

  it.each(["ordinary", "after thread admission", "another mailbox"] as const)(
    "keeps an authenticated colleague held under old Spam advice (%s)",
    async (mode) => {
      await runMigrations(PG_TEST_URL);
      const client = postgres(PG_TEST_URL, { max: 3, onnotice: () => {} });
      const db = brandDialect(drizzle(client, { schema }), "pg") as unknown as Tx;
      try {
        const accountId = randomUUID();
        const at = new Date(Date.UTC(2026, 7, 2));
        const folder = "ohmail/Screener";
        const colleague = "colleague" + "@workshop.invalid";
        const stranger = "visitor" + "@partner.invalid";
        await db.insert(accounts).values({ id: accountId, name: "Workshop" });
        const [mailbox] = await db
          .insert(mailboxes)
          .values({
            accountId,
            provider: "imap",
            address: "reader" + "@workshop.invalid",
          })
          .returning({ id: mailboxes.id });
        const mailboxId = mailbox!.id;
        await db.insert(accountSettings).values({
          accountId,
          screenerAutoActAt: at,
          screeningScope: "all_time",
        });
        const hold = async (fromAddress: string, uid: number, receivingId = mailboxId, advise = true) => {
          const [message] = await db
            .insert(messages)
            .values({
              accountId,
              mailboxId: receivingId,
              bodyHash: "workshop",
              dedupKey: randomUUID(),
              fromAddress,
              authVerdict: "pass",
              subject: "Thursday meeting",
              date: at,
              createdAt: at,
              nativeLocator: { folder, ref: `1:${uid}` },
            })
            .returning({ id: messages.id });
          const messageId = message!.id;
          await db.insert(folderState).values({
            accountId,
            messageId,
            observedFolder: folder,
            desiredFolder: folder,
            lastSetBy: "us",
            reconcileStatus: "reconciled",
            conflict: false,
          });
          await db.insert(messageInstances).values({
            accountId,
            mailboxId: receivingId,
            messageId,
            folder,
            uidvalidity: 1n,
            uid,
            isPrimary: true,
          });
          if (advise)
            await storeScreenerSuggestion(db, {
              accountId,
              messageId,
              destination: "ohmail/Quarantine",
              spam: true,
              confidence: 0.99,
              rationale: "",
              senderReason: "none",
            });
          if (mode === "after thread admission") {
            await db.insert(rules).values({
              accountId,
              kind: "sender",
              match: fromAddress,
              enabled: true,
              destination: "INBOX",
              provenance: "promoted",
              createdAt: at,
              updatedAt: at,
              admittedThreadId: randomUUID(),
            });
          }
          return messageId;
        };
        const trusted = await hold(colleague, 1, mailboxId, mode !== "another mailbox");
        let fileable: string;
        if (mode === "another mailbox") {
          const [second] = await db
            .insert(mailboxes)
            .values({
              accountId,
              provider: "imap",
              address: "reader" + "@other.invalid",
            })
            .returning({ id: mailboxes.id });
          fileable = await hold(colleague, 2, second!.id);
        } else {
          fileable = await hold(stranger, 2);
        }

        await screenerAutoActPass(db, { accountId, consent: screenerActConsentFrom(accountId) }, at);

        const intent = async (id: string) => {
          const [row] = await db.select().from(folderState).where(eq(folderState.messageId, id));
          return row?.desiredFolder;
        };
        expect(await intent(fileable)).toBe("ohmail/Quarantine");
        expect(await intent(trusted)).toBe(folder);
      } finally {
        await client.end();
      }
    },
    90_000,
  );
});
