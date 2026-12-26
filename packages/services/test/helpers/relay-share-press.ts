import { expect } from "vitest";
import { eq } from "drizzle-orm";
import { mailboxes, messageBodies, contacts, folderState, learningSignals, rules } from "@trafficflow/db";
import { ScreenerService } from "../../src/screener-service.js";
import type { ServiceContext } from "../../src/context.js";
import { seedMessage } from "../helpers.js";

export async function pressShare(ctx: ServiceContext, mailboxId: string) {
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const from = ["notifications", "adobe.com"].join("@");
  const held = (fromName: string) =>
    seedMessage(db, accountId, mailboxId, { from, fromName, authVerdict: "pass" });
  const pressed = await held("Alex (via Adobe Acrobat)");
  const other = await held("Sam (via Adobe Acrobat)");
  const invoice = await held("Adobe Billing");
  const service = new ScreenerService({});
  const folder = async (id: string) =>
    (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!.desiredFolder;
  const result = await service.decide(ctx, pressed, { decision: "yes" });
  expect(result).toMatchObject({ createdRuleId: null, createdRule: null, retargetedRules: [] });
  expect(await folder(pressed)).toBe("INBOX");
  expect(await folder(other)).toBe("ohmail/Screener");
  expect(await folder(invoice)).toBe("ohmail/Screener");
  expect(await db.select().from(rules).where(eq(rules.accountId, accountId))).toHaveLength(0);
  expect(await db.select().from(contacts).where(eq(contacts.accountId, accountId))).toHaveLength(0);
  expect(
    await db.select().from(learningSignals).where(eq(learningSignals.accountId, accountId)),
  ).toHaveLength(0);

  await service.decide(ctx, invoice, { decision: "yes" });
  expect(await folder(invoice)).toBe("INBOX");
  expect(await folder(other)).toBe("ohmail/Screener");
  expect(await db.select().from(rules).where(eq(rules.accountId, accountId))).toHaveLength(1);
}

export async function pressSharer(
  ctx: ServiceContext,
  mailboxId: string,
  decision: "yes" | "no",
  provider: "Drive" | "Adobe",
) {
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const from = (
    provider === "Drive" ? ["drive-shares-dm-noreply", "google.com"] : ["message", "adobe.com"]
  ).join("@");
  const sharer = ["alex", "outside.example"].join("@");
  const seed = (name: string) =>
    seedMessage(db, accountId, mailboxId, { from, fromName: name + " via " + provider, authVerdict: "pass" });
  const id = await seed("Alex");
  const other = await seed("Sam");
  await db
    .insert(messageBodies)
    .values({ accountId, messageId: id, text: "", headers: { "reply-to": ["Alex <" + sharer + ">"] } });
  const result = await new ScreenerService({}).decide(ctx, id, { decision });
  const destination = decision === "yes" ? "INBOX" : "ohmail/Screened";
  expect(result).toMatchObject({ createdRuleId: null, createdRule: null, retargetedRules: [] });
  for (const table of [rules, contacts, learningSignals]) {
    expect(await db.select().from(table).where(eq(table.accountId, accountId))).toHaveLength(0);
  }
  const folder = async (key: string) =>
    (await db.select().from(folderState).where(eq(folderState.messageId, key)))[0]!.desiredFolder;
  expect(await folder(id)).toBe(destination);
  expect(await folder(other)).toBe("ohmail/Screener");
}

export async function rememberShare(
  ctx: ServiceContext,
  mailboxId: string,
  service: "Dropbox" | "WeTransfer",
) {
  const { bindDb, mailboxCredentials, messages, mailboxFolders, messageInstances } =
    await import("@trafficflow/db");
  const { RulesService } = await import("../../src/rules-service.js");
  const { planChange } = await import("@trafficflow/core/mail");
  const { makeDrizzleRepo } = await import("@trafficflow/core/adapters/drizzle-repo");
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const host = service.toLowerCase() + ".com";
  const from = [service === "Dropbox" ? "no-reply" : "noreply", host].join("@");
  const address = ["alex", "work.example"].join("@");
  const subject =
    service === "Dropbox" ? "Alex shared a folder with you" : "Alex sent you a file via WeTransfer";
  const report =
    "mx.google.com; dmarc=pass header.from=" +
    host +
    "; dkim=pass header.d=" +
    host +
    "; spf=pass smtp.mailfrom=" +
    host;
  await db.insert(mailboxCredentials).values({
    accountId,
    mailboxId,
    transport: "imap",
    meta: { host: "imap.gmail.com" },
    keyVersion: 1,
    secretEnc: "unused",
  });
  await db
    .update(mailboxes)
    .set({ createdAt: new Date(0), initialImportCompletedAt: new Date(0) })
    .where(eq(mailboxes.id, mailboxId));
  const sent = await seedMessage(db, accountId, mailboxId, {
    from: ["me", "home.example"].join("@"),
    subject: "Hello",
    folder: "Sent",
  });
  await db
    .update(messages)
    .set({ toAddresses: [{ address, name: null }] })
    .where(eq(messages.id, sent));
  await db
    .insert(mailboxFolders)
    .values({ accountId, mailboxId, folder: "Sent", uidvalidity: 7n, uidnext: 9n });
  await db.insert(messageInstances).values({
    accountId,
    mailboxId,
    messageId: sent,
    folder: "Sent",
    uidvalidity: 7n,
    uid: 1,
    isPrimary: true,
  });
  await db.insert(contacts).values({ accountId, address: from, name: service, source: "person" });
  await db.insert(rules).values({
    accountId,
    kind: "sender",
    match: from,
    destination: "INBOX",
    enabled: true,
    priority: 0,
    provenance: "manual",
  });
  const id = await seedMessage(db, accountId, mailboxId, {
    from,
    fromName: service,
    subject,
    authVerdict: "pass",
  });
  await db.insert(messageBodies).values({
    accountId,
    messageId: id,
    text: "",
    headers: { "authentication-results": [report], "reply-to": [address.toUpperCase()] },
  });
  const screener = new ScreenerService({});
  const settings = new RulesService();
  const key = service.toLowerCase() + ":" + address;
  const arrive = async (reply = address, sender = from) => {
    const raw = Buffer.from(
      [
        "From: Alex via " + (sender === from ? service : "Adobe Acrobat") + " <" + sender + ">",
        "Reply-To: " + reply,
        "Authentication-Results: " + report.replaceAll(host, sender.split("@")[1]!),
        "Subject: " + subject,
        "",
        "https://app.box.com/s/example",
      ].join("\r\n"),
    );
    return (
      await planChange(
        { type: "create", locator: { folder: "INBOX", ref: "1:1" }, raw },
        { repo: makeDrizzleRepo(db), accountId, mailboxId, trustedAuthservIds: new Set(["mx.google.com"]) },
      )
    ).new?.desired;
  };
  const gate = "ohmail/Screener";
  expect(await arrive()).toBe(gate);
  const row = (await screener.list(ctx)).items.find((item) => item.messageId === id);
  expect(row?.share).toEqual({ service, address, written: true });
  await expect(
    screener.decide(ctx, id, { decision: "yes", alwaysFrom: ["other", "work.example"].join("@") }),
  ).rejects.toMatchObject({ httpStatus: 400 });
  const answer = await screener.decide(ctx, id, { decision: "yes", alwaysFrom: address });
  expect(answer).toMatchObject({ createdRule: { kind: "share", match: key } });
  const saved = (await settings.list(ctx)).find((r) => r.kind === "share");
  expect(saved?.match).toBe(key);
  expect(await arrive()).toBe("INBOX");
  expect(await arrive(["other", "work.example"].join("@"))).toBe(gate);
  expect(await arrive(address, ["message", "adobe.com"].join("@"))).toBe(gate);
  await settings.remove(
    { ...ctx, db: bindDb(db, { account: accountId }) as ServiceContext["db"] },
    saved!.id,
  );
  expect(await arrive()).toBe(gate);
  expect((await settings.list(ctx)).map((r) => r.match)).toEqual([from]);
}

export async function refuseShare(ctx: ServiceContext, mailboxId: string) {
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const { accountId } = ctx;
  const from = ["message", "adobe.com"].join("@");
  const address = ["alex", "work.example"].join("@");
  const screener = new ScreenerService({});
  // Both notices are live deliveries after the initial mailbox import.
  await db
    .update(mailboxes)
    .set({ initialImportCompletedAt: new Date(0) })
    .where(eq(mailboxes.id, mailboxId));
  const letter = async () => {
    const id = await seedMessage(db, accountId, mailboxId, {
      from,
      fromName: address + " via Adobe Acrobat",
      authVerdict: "pass",
    });
    await db
      .insert(messageBodies)
      .values({ accountId, messageId: id, text: "", headers: { "reply-to": [address] } });
    return id;
  };
  await screener.decide(ctx, await letter(), { decision: "yes" });
  const id = await letter();
  expect((await screener.list(ctx)).items.find((item) => item.messageId === id)?.share).toEqual({
    service: "Adobe Acrobat",
  });
  await expect(screener.decide(ctx, id, { decision: "yes", alwaysFrom: address })).rejects.toMatchObject({
    httpStatus: 400,
  });
  expect(await db.select().from(rules).where(eq(rules.accountId, accountId))).toHaveLength(0);
}

export async function shareActions(ctx: ServiceContext, mailboxId: string) {
  const { messages } = await import("@trafficflow/db");
  const { relayShareSql } = await import("../../src/relay-share.js");
  const { accountId } = ctx;
  const db = ctx.db as unknown as Parameters<typeof seedMessage>[0];
  const from = ["no-reply", "dropbox.com"].join("@");
  const seed = async (subject: string, snippet: string, sender = from, name = "Dropbox") => {
    const id = await seedMessage(db, accountId, mailboxId, {
      from: sender,
      fromName: name,
      subject,
      authVerdict: "pass",
    });
    await db.update(messages).set({ snippet }).where(eq(messages.id, id));
    return id;
  };
  const service = new ScreenerService({});
  const plain = await seed("Your unshared files", "Your Dropbox is full");
  const activity = await seed("Your weekly activity: 3 files shared", "Shared files this week");
  const custom = await seed("Contract", "Plans", ["dse", "docusign.net"].join("@"), "DocuSign");
  const one = await seed("Plans", "Alex shared a folder with you.");
  const two = await seed("Alex shared a file with you", "Plans");
  const more = await seed("Alex shared a file with you", "Design");
  // Addresses at the edge of a relay's name: a subdomain, a longer name with the same end, a dot after it, no address.
  const words = ["Alex shared a file with you", "Plans"] as const;
  for (const sender of ["mail.dropbox.com", "notdropbox.com", "dropbox.com.", "dropbox.com.example", "DROPBOX.COM"])
    await seed(...words, ["no-reply", sender].join("@"));
  await seed(...words, " ");
  const { dialect } = await import("@trafficflow/db/dialect");
  const offered = await db
    .select({ id: messages.id, relay: relayShareSql().as("relay"), quick: relayShareSql(undefined, dialect(ctx.db)).as("quick") })
    .from(messages)
    .where(eq(messages.accountId, accountId));
  // Naming the store changes how an address is turned away, never the answer.
  expect(offered.filter((r) => Boolean(r.relay) !== Boolean(r.quick))).toEqual([]);
  expect(offered.filter((r) => Boolean(r.quick)).length).toBeGreaterThan(3);
  const relay = (id: string) => Boolean(offered.find((r) => r.id === id)?.relay);
  expect.soft(relay(plain)).toBe(false);
  expect.soft(relay(activity)).toBe(false);
  expect.soft(relay(custom)).toBe(true);
  expect.soft(relay(one)).toBe(true);
  expect.soft(relay(two)).toBe(true);
  for (const [id, dest] of [
    [one, "ohmail/Screened"],
    [two, "ohmail/Quarantine"],
  ] as const) {
    const response = await service.decide(ctx, id, { decision: "no", dest });
    expect(response).toMatchObject({ createdRuleId: null, createdRule: null });
    expect((await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]?.desiredFolder).toBe(
      dest,
    );
  }
  for (const table of [rules, contacts, learningSignals])
    expect(await db.select().from(table).where(eq(table.accountId, accountId))).toHaveLength(0);
  await service.decide(ctx, plain, { decision: "yes" });
  expect((await db.select().from(folderState).where(eq(folderState.messageId, more)))[0]?.desiredFolder).toBe(
    "ohmail/Screener",
  );
  expect((await db.select().from(rules).where(eq(rules.accountId, accountId))).map((r) => r.match)).toEqual([
    from,
  ]);
}
