import { apiRoutes, createApp } from "@trafficflow/api";
import { createLogger } from "@trafficflow/core";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { formatClaim, readLeasePeek } from "@trafficflow/core/adapters/organizer-lease";
import {
  accountSettings,
  contacts,
  folderState,
  mailboxes,
  messages,
  rules,
  UNMETERED_ACCESS,
} from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS,
  MIGRATED_DB_TEARDOWN_BUDGET_MS,
  throwawayDb,
} from "@trafficflow/db/testing";
import { makeMailboxService } from "@trafficflow/services";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeDeps, req, seedSession } from "../../../packages/api/test/helpers.js";
import { imapCfg, rawClient, emlOf } from "../../../packages/organizer/test/_workerenv.js";
import { rigAppendDate } from "../../../test/support/rig-append-date.js";
import { startWorker } from "../src/index.js";

const app = createApp(apiRoutes);
const installId = "cloud-mailbox-add";

describe.each(["imap", "google", "live-holder"] as const)("adding a mailbox on Cloud through %s", (door) => {
  const fixture = throwawayDb("worker_added_mailbox");
  const owned = makeOwnedDb(fixture.url);

  beforeAll(() => fixture.createFromTemplate(), MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    try {
      await owned.close();
    } finally {
      await fixture.drop();
    }
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  it(
    "screens new senders when free and respects a live holder without logging its name",
    async () => {
      const db = owned.db;
      const now = new Date();
      const { deps } = await makeDeps(now, {}, { db });
      const session = await seedSession(db, { now, lastTwofaAt: now });
      const accountId = session.accountId;
      const cfg = imapCfg();
      const correspondent = "correspondent@fixture.example";
      const filtered = "filtered@fixture.example";
      const alias = "alias@fixture.example";
      const aliasRecipient = "alias-recipient@fixture.example";
      const peerName = "peer@fixture.example";
      const baseline = new Date(now.getTime() - 86_400_000);
      await db.insert(accountSettings).values({
        accountId,
        screeningBaselineAt: baseline,
        screeningScope: "all_time",
        seedConfirmedAt: baseline,
      });
      await db.insert(mailboxes).values({
        accountId,
        address: "existing@fixture.example",
        provider: "imap",
        organizeConsentedAt: baseline,
      });
      await db.insert(rules).values({
        accountId,
        kind: "sender",
        match: filtered,
        destination: "ohmail/News",
      });

      // The new inbox already has mail before the API writes its row.
      vi.restoreAllMocks();
      const server = await rawClient(cfg);
      try {
        await server.append(
          "INBOX",
          emlOf({
            from: "stranger@fixture.example",
            subject: "New sender",
            messageId: "stranger@fixture.example",
          }),
        );
        await server.append("INBOX", emlOf({ from: filtered, subject: "Account rule", messageId: filtered }));
        await server.append(
          "INBOX",
          emlOf({ from: correspondent, subject: "Waiting for you", messageId: "waiting@fixture.example" }),
        );
        if (door !== "google") {
          // Let the server stamp a live claim. Avoiding GreenMail's noon hour can age it by nearly an hour.
          const staleAt = door === "live-holder" ? undefined : rigAppendDate(86_400_000, now.getTime());
          const claimAt = staleAt ?? now;
          const meta = "ohmail._meta";
          await server.mailboxCreate(meta);
          await server.append(
            meta,
            formatClaim({
              installId: "retired-computer",
              kind: "local",
              displayName: peerName,
              heartbeat: claimAt,
              claimedAt: claimAt,
              authorizedAt: claimAt,
              capabilities: [],
              nonce: "retired-computer-nonce",
            }),
            ["\\Seen"],
            staleAt,
          );
        }
        const sentAt = new Date(Date.UTC(2016, 4, 6, 8, 15));
        await server.mailboxCreate("Sent");
        await server.append(
          "Sent",
          [
            "Message-ID: <writing@fixture.example>",
            `From: ${cfg.auth.user}`,
            `To: ${correspondent}, ${filtered}`,
            "Subject: An earlier letter",
            `Date: ${sentAt.toUTCString()}`,
            "",
            "A letter written before connecting.",
          ].join("\r\n"),
          ["\\Seen"],
          sentAt,
        );
        await server.append(
          "Sent",
          [
            "Message-ID: <alias-writing@fixture.example>",
            `From: ${alias}`,
            `To: ${aliasRecipient}, ${alias}, ${filtered}`,
            "Subject: A letter from an alias",
            `Date: ${sentAt.toUTCString()}`,
            "",
            "A letter written from an alternate address before connecting.",
          ].join("\r\n"),
          ["\\Seen"],
          sentAt,
        );
      } finally {
        await server.logout();
      }

      deps.services = {
        ...deps.services!,
        entitlementsPort: "unmetered",
        mailbox: makeMailboxService({
          installId,
          keyProvider: deps.keyProvider,
          accessOf: async () => UNMETERED_ACCESS,
          signatureChecks: false,
        }),
      };
      const grant = {
        access_token: "fixture-access",
        refresh_token: "fixture-refresh",
        expires_in: 3600,
        scope: "https://mail.google.com/ openid https://www.googleapis.com/auth/userinfo.email",
        id_token: `x.${Buffer.from(JSON.stringify({ email: cfg.auth.user, email_verified: true })).toString("base64url")}.x`,
      };
      deps.googleMail = {
        clientId: "fixture-client",
        clientSecret: "fixture-secret",
        onboarding: true,
        redirectUri: "https://fixture.example/mail/oauth/google/callback",
      };
      deps.oauthFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => grant,
        text: async () => JSON.stringify(grant),
      });
      const post = (path: string, body: unknown) =>
        app.handle(
          req("POST", path, {
            bearer: session.token,
            body: JSON.stringify(body),
          }),
          deps,
        );
      // The provider login checks are isolated here. Sync, folder placement and the lease use GreenMail.
      vi.spyOn(ImapAdapter.prototype, "connect").mockResolvedValue(undefined);
      vi.spyOn(ImapAdapter.prototype, "close").mockResolvedValue(undefined);
      let response: Response;
      try {
        if (door === "google") {
          const started = await post("/mail/oauth/google/start", {});
          expect(started.status).toBe(201);
          const body = await started.json();
          response = await post("/mail/oauth/google/complete", {
            state: (body.data ?? body).state,
            code: "fixture-code",
          });
          expect(response.status).toBe(201);
        } else {
          response = await post("/mailboxes", {
            provider: "imap",
            address: cfg.auth.user,
            imap: {
              host: "imap.fixture.example",
              port: 993,
              secure: true,
              user: cfg.auth.user,
              pass: cfg.auth.pass,
            },
          });
          expect(response.status).toBe(201);
        }
      } finally {
        vi.restoreAllMocks();
      }
      const result = await response.json();
      const added = result.data ?? result;
      const mailboxId: string = door === "google" ? added.mailbox.id : added.id;

      if (door === "google") {
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(grant));
      }
      if (door !== "google") {
        const reader = new ImapAdapter(cfg);
        await reader.connect();
        try {
          const lease = await readLeasePeek({ io: reader.leasePeekIo(), now: new Date() });
          expect(lease.state).toBe(door === "live-holder" ? "held" : "stopped");
          expect(lease.holders.map((holder) => holder.kind)).toEqual(["local"]);
        } finally {
          await reader.close();
        }
      }

      const lines: string[] = [];
      const worker = await startWorker({
        databaseUrl: fixture.url,
        keyProvider: deps.keyProvider,
        pollIntervalMs: 400,
        rosterIntervalMs: 400,
        sentDomain: "fixture.example",
        logger: createLogger({ service: "worker", sink: (line) => lines.push(line) }),
        organizer: { installId, displayName: "Cloud", staleAfterMs: 60_000 },
        adapterFactory: (_config, ctx) => new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError }),
        googleMail: { clientId: "fixture-client", clientSecret: "fixture-secret" },
      });
      try {
        const get = async (path: string) => {
          const read = await app.handle(req("GET", path, { bearer: session.token }), deps);
          expect(read.status, path).toBe(200);
          const body = await read.json();
          return body.data ?? body;
        };

        if (door === "live-holder") {
          await expect
            .poll(async () => {
              const [row] = await db
                .select({
                  state: mailboxes.organizerState,
                  role: mailboxes.organizerRole,
                })
                .from(mailboxes)
                .where(eq(mailboxes.id, mailboxId));
              return row;
            }, { timeout: 15_000 })
            .toEqual({ state: "held", role: "reader" });
          const mailbox = await get(`/mailboxes/${mailboxId}`);
          expect(mailbox.organizedBy?.name === peerName).toBe(true);
          const reader = new ImapAdapter(cfg);
          await reader.connect();
          try {
            const lease = await readLeasePeek({ io: reader.leasePeekIo(), now: new Date() });
            expect(lease.holders.filter((holder) => holder.fresh).map((holder) => holder.kind)).toEqual(["local"]);
          } finally {
            await reader.close();
          }
          const event = lines.find((line) => line.includes('"event":"organizer_stand_down"'));
          expect(event !== undefined).toBe(true);
          expect(lines.some((line) => line.includes(peerName)), "the peer's name reached the log sink").toBe(false);
          expect(JSON.parse(event!)).toMatchObject({ organizerState: "held", kind: "local" });
          return;
        }

        const placement = async (header: string) =>
          (
            await db
              .select({
                id: messages.id,
                folder: folderState.desiredFolder,
              })
              .from(messages)
              .innerJoin(folderState, eq(folderState.messageId, messages.id))
              .where(and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, header)))
          )[0];
        // Read the first committed placement as soon as it exists, including a wrong one.
        const first = await vi.waitFor(
          async () => {
            const stored = await placement("stranger@fixture.example");
            expect(stored).toBeDefined();
            return stored;
          },
          { timeout: 15_000 },
        );
        expect(first.folder).toBe("ohmail/Screener");
        expect(await placement(filtered)).toMatchObject({ folder: "ohmail/News" });
        // Written to in the Sent folder, which is imported after the Inbox: known before the Inbox is judged.
        const waiting = await vi.waitFor(
          async () => {
            const stored = await placement("waiting@fixture.example");
            expect(stored).toBeDefined();
            return stored;
          },
          { timeout: 10_000 },
        );
        expect(waiting?.folder).toBe("INBOX");

        expect(await get(`/mailboxes/${mailboxId}`)).toMatchObject({
          organizerRole: "organizer",
          organizedBy: null,
        });
        expect((await get("/screener")).items).toHaveLength(1);
        expect(
          (await get("/messages?view=imbox")).items.some((item: { id: string }) => item.id === first.id),
        ).toBe(false);
        const reader = new ImapAdapter(cfg);
        await reader.connect();
        try {
          const lease = await readLeasePeek({ io: reader.leasePeekIo(), now: new Date() });
          expect(lease.holders.filter((holder) => holder.fresh).map((holder) => holder.kind)).toEqual([
            "cloud",
          ]);
        } finally {
          await reader.close();
        }

        await expect
          .poll(
            async () => {
              return (
                await db
                  .select({ id: contacts.id })
                  .from(contacts)
                  .where(and(eq(contacts.accountId, accountId), eq(contacts.address, correspondent)))
              ).length;
            },
            { timeout: 10_000 },
          )
          .toBe(1);
        expect(
          await db
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.accountId, accountId), eq(contacts.address, filtered))),
        ).toHaveLength(0);
        await expect.poll(
          async () => (await placement("alias-writing@fixture.example"))?.folder,
          { timeout: 10_000 },
        ).toBe("Sent");
        expect(await db.select({ id: contacts.id }).from(contacts)
          .where(and(eq(contacts.accountId, accountId), eq(contacts.address, alias)))).toHaveLength(0);
        const followUp = await rawClient(cfg);
        try {
          await followUp.append(
            "INBOX",
            emlOf({
              from: correspondent,
              subject: "From a correspondent",
              messageId: correspondent,
            }),
          );
          await followUp.append(
            "INBOX",
            emlOf({
              from: aliasRecipient,
              subject: "From a correspondent of the alias",
              messageId: aliasRecipient,
            }),
          );
        } finally {
          await followUp.logout();
        }
        await expect
          .poll(async () => (await placement(correspondent))?.folder, { timeout: 10_000 })
          .toBe("INBOX");
        const firstAliasPlacement = await vi.waitFor(
          async () => {
            const stored = await placement(aliasRecipient);
            expect(stored).toBeDefined();
            return stored;
          },
          { timeout: 10_000 },
        );
        expect(firstAliasPlacement.folder).toBe("INBOX");
        const accepted = await placement(correspondent);
        expect((await get("/messages?view=imbox")).items.map((item: { id: string }) => item.id)).toContain(
          accepted?.id,
        );
      } finally {
        try {
          await worker.stop();
        } finally {
          vi.restoreAllMocks();
        }
      }
    },
    45_000,
  );
});
