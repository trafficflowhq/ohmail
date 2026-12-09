import { and, asc, eq, gt } from "drizzle-orm";
import type { EngineMessage, FirstReadCounts, FirstReadWindow } from "@ohmail/wire";
import {
  decisionForSender, indexConsentRules, partitionMail, placeMessage, readSenderActivity,
  type ConsentOptions,
} from "@trafficflow/core/consent-placement";
import { effectForDestination } from "@trafficflow/core/rule-order";
import { isSentFolderOf } from "@trafficflow/core/mail";
import { accountSettings, mailboxes, messages, rules, rulesTheActWrote, readGoneMailboxIds, mailboxCountsAsOwn } from "@trafficflow/db";
import { bridgeTx, type Db, type ServiceContext } from "./context.js";
import {
  mailboxProfileRows, mailboxProfileRowToDTO, materializeMessagesInOrder, ruleRowToDTO,
} from "./dto/materialize.js";
import { foldersEnabled, listUserFolders } from "./folders.js";
import { ownedMessages } from "./message-service.js";
import { effectiveScreeningWindows } from "./screening-window.js";

const PAGE = 500;

/** Gather the archive in bounded reads independently of the device's presentation window. */
async function readMessages(db: Db, accountId: string): Promise<EngineMessage[]> {
  const out: EngineMessage[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await db.select({ id: messages.id }).from(messages)
      .where(and(ownedMessages(accountId), after === undefined ? undefined : gt(messages.id, after)))
      .orderBy(asc(messages.id)).limit(PAGE);
    if (page.length === 0) return out;
    const letters = await materializeMessagesInOrder(db, accountId, page.map(({ id }) => id));
    for (const letter of letters) out.push(letter);
    if (page.length < PAGE) return out;
    after = page.at(-1)!.id;
  }
}

type Roster = readonly (typeof mailboxes.$inferSelect)[];

/** First read counts use the same placement as the mirror, over the complete stored mailbox roster. */
export async function readFirstReadCounts(
  ctx: ServiceContext, db: Db, roster: Roster, now: Date, window: FirstReadWindow,
): Promise<Map<string, FirstReadCounts>> {
  const { accountId } = ctx;
  const byMailbox = await effectiveScreeningWindows(ctx, db);
  if (window !== "current") {
    const [settings] = await db.select({ baselineAt: accountSettings.screeningBaselineAt }).from(accountSettings)
      .where(eq(accountSettings.accountId, accountId)).limit(1);
    for (const [id, stored] of byMailbox) {
      byMailbox.set(id, {
        ...stored,
        baselineAt: (settings?.baselineAt ?? now).toISOString(),
        dormancyDays: window === "all" ? stored.dormancyDays : Number(window),
        scope: window === "all" ? "all_time" : "window",
      });
    }
  }
  const opts: ConsentOptions = {
    now,
    byMailbox: Object.fromEntries(byMailbox),
    firstImportDoneAt: Object.fromEntries(roster.map((m) => [m.id, m.initialImportCompletedAt?.toISOString() ?? null])),
  };
  const own = new Set(roster.filter((m) => mailboxCountsAsOwn(m)).map((m) => m.address.trim().toLowerCase()));
  const gone = new Set(await readGoneMailboxIds(bridgeTx(db), accountId));
  const sent = new Map(roster.map((m) => [m.id, m.sentFolder]));
  const folders = await foldersEnabled(db, accountId) ? await listUserFolders(db, accountId) : [];
  const userFolders = new Set(folders.map((f) => `${f.mailboxId}|${f.folder}`));
  const local = await db.select().from(rules).where(eq(rules.accountId, accountId));
  const byOhmail = await rulesTheActWrote(bridgeTx(db), accountId, local);
  const profileRows = await mailboxProfileRows(db, accountId);
  const profiles = new Map(profileRows.flatMap((row) => {
    const profile = mailboxProfileRowToDTO(row);
    return profile ? [[profile.mailboxId, indexConsentRules(profile.rules)] as const] : [];
  }));
  const index = indexConsentRules(local.map((r) => ruleRowToDTO(r, byOhmail.has(r.id))), profiles);
  const all = await readMessages(db, accountId);
  const live = gone.size === 0 ? all : all.filter((m) => !gone.has(m.mailboxId));
  const isOwnSent = (m: EngineMessage) => isSentFolderOf(m.folder, sent.get(m.mailboxId));
  const decision = (m: EngineMessage) => decisionForSender(index, m.from.address, m.mailboxId);
  const placed = partitionMail({
    messages: all, live, index, opts, own, gone,
    heldAhead: new Set(),
    inUserFolder: (m) => userFolders.has(`${m.mailboxId}|${m.folder}`),
    isOwnSent,
    // Queue pagination only affects the presentation of active messages between Inbox and Screener.
    notWaiting: () => false,
    decision,
    userFolderDecision: decision,
    placement: (m) => {
      // The wire folder already reflects body-conditioned filing by the organizer.
      const verdict = placeMessage(index, m, () => null);
      if (verdict.undecided) return null;
      if (verdict.rule) return verdict.rule.destination;
      const standing = decision(m);
      return standing !== null && effectForDestination(standing) === "deny" ? standing : null;
    },
    senderActivity: (rows) => readSenderActivity(rows, opts, own, index),
    newestFirst: () => all,
  });
  const history = new Set(placed.history.map((m) => m.id));
  const counts = new Map<string, FirstReadCounts>();
  for (const message of live) {
    let figures = counts.get(message.mailboxId);
    if (figures === undefined) {
      figures = { imported: 0, screened: 0, history: 0 };
      counts.set(message.mailboxId, figures);
    }
    figures.imported++;
    if (history.has(message.id)) figures.history++;
    else if (!isOwnSent(message)) figures.screened++;
  }
  return counts;
}
