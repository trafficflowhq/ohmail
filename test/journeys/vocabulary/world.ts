import { ohbox, reads, receipts, waiting } from "@ohmail/testing";
import { and, eq } from "drizzle-orm";
import { storedTimeOf } from "@ohmail/cal-core";
import { accountSettings, calAttendees, calCalendars, calConnections, calEvents, folderState, mailboxes, mailboxFolders, messages, messageStates, messageTags, tags } from "@trafficflow/db";
import type { Db } from "@trafficflow/services";
import { seedBody, seedContact, seedMailbox, seedMessage, seedRule, seedSearchDocuments, seedThread } from "../../../packages/api/test/helpers.js";

/**
 * The world a journey starts in, said once and planted by whichever planter the setting has.
 * Every sender is invented, and every address is under the reserved example domain.
 */
export type Pile = "ohbox" | "reads" | "receipts" | "screener";

export interface ConversationSpec {
  from: { name: string; address: string };
  subject: string;
  pile: Pile;
  /** How many letters the conversation holds (default 1). */
  letters?: number;
  unread?: boolean;
  folder?: string;
  tag?: string;
  triage?: "reply_later" | "set_aside" | "bubbled_up";
  ageDays?: number;
  authVerdict?: "fail";
  /** The account deleted the letters from their original pile. */
  deleted?: boolean;
  /** The newest letter's text. */
  text?: string;
  /** The newest letter as HTML, for a journey about what a letter may load. */
  html?: string;
}

export interface WorldSpec {
  mailbox?: { address: string };
  conversations: ConversationSpec[];
  searchDocuments?: boolean;
  /** Rules the account already has: mail from `from` is filed into `pile`. */
  rules?: Array<{ from: { address: string }; pile: Pile }>;
}

/** What a journey may know of a planted conversation: its row's two halves, and its letters' ids at the far end. */
export interface Planted {
  from: string;
  subject: string;
  messageIds: string[];
  folderId?: string;
  tagId?: string;
}

export interface Planter {
  kind: "fixtures" | "api" | "mail";
  plant(spec: WorldSpec): Promise<Planted[]>;
}

/**
 * The demo's world. It is read-only: nothing can be planted in it, so a journey asks for a
 * conversation it already holds and is refused when it holds none like it.
 */
export function fixturesPlanter(): Planter & {
  find(want: { pile: Pile; unread?: boolean }): Planted;
  /** How many conversations of that kind the demo's world holds. */
  count(want: { pile: Pile; unread?: boolean }): number;
} {
  const piles = {
    ohbox, reads, receipts,
    // A waiting sender's row is named by their newest held letter.
    screener: waiting.map((w) => ({ from: w.from, subject: w.held[w.held.length - 1]?.subject ?? "", unread: true, id: w.id })),
  };
  return {
    kind: "fixtures",
    plant() {
      return Promise.reject(new Error("the demo's world is read-only: ask it for a conversation with find()"));
    },
    count(want) {
      return piles[want.pile].filter((m) => want.unread === undefined || m.unread === want.unread).length;
    },
    find(want) {
      const hit = piles[want.pile].find((m) => want.unread === undefined || m.unread === want.unread);
      if (!hit) throw new Error(`the demo's world holds no ${want.unread ? "unread " : ""}conversation in ${want.pile}`);
      return { from: hit.from.name, subject: hit.subject, messageIds: [hit.id] };
    },
  };
}

type CalendarTiming = (today: string) => { start: number; end: number };

const FOLDER: Record<Pile, string> = {
  ohbox: "INBOX", reads: "ohmail/News", receipts: "ohmail/Receipts", screener: "ohmail/Screener",
};

/** Seeds an account's mail through the server's own tables' test helpers; the far end is the API's answer. */
export function apiPlanter(db: Db, account: { accountId: string }, now: () => Date): Planter & {
  mailboxId(): Promise<string>;
  plantCalendarInvitation(
    title: string,
    timing?: CalendarTiming,
  ): Promise<{ date: string; id: string; connectionId: string }>;
  plantCaldavException(title: string): Promise<void>;
} {
  let mailbox: string | null = null;
  const mailboxId = async (address?: string): Promise<string> => {
    mailbox ??= await seedMailbox(db, {
      accountId: account.accountId, address: address ?? "mila@lichtgrat.example",
      folders: Object.values(FOLDER).map((folder) => ({ folder })),
    });
    return mailbox;
  };
  async function plantCalendarInvitation(title: string, timing?: CalendarTiming) {
    const accountId = account.accountId;
    const attendee = ["guest", "example.test"].join("@");
    const organizer = ["host", "example.test"].join("@");
    await mailboxId(attendee);
    const day = now().toISOString().slice(0, 10);
    const [connection] = await db.insert(calConnections).values({
      accountId, provider: "google", label: "Studio", status: "active", principal: attendee,
    }).returning({ id: calConnections.id });
    const [calendar] = await db.insert(calCalendars).values({
      accountId, connectionId: connection!.id, providerId: "studio", access: "owner", name: "Studio",
      shown: true, lastSyncedAt: now(),
      windowStart: new Date(now().getTime() - 45 * 86_400_000).toISOString().slice(0, 10),
      windowEnd: new Date(now().getTime() + 45 * 86_400_000).toISOString().slice(0, 10),
    }).returning({ id: calCalendars.id });
    const times = timing?.(day);
    const start = times?.start ?? Date.parse(day) + 10 * 3_600_000;
    const end = times?.end ?? Date.parse(day) + 11 * 3_600_000;
    const [event] = await db.insert(calEvents).values({
      accountId, calendarId: calendar!.id, providerId: "workshop", versionTag: '"1"', uid: "workshop",
      title, organizer, organizerName: "Workshop organizer", myAnswer: "accepted", busy: true,
      startKind: "instant", startLocal: storedTimeOf({ kind: "instant", epochMs: start }).value,
      endKind: "instant", endLocal: storedTimeOf({ kind: "instant", epochMs: end }).value,
      startsAt: new Date(start), endsAt: new Date(end),
    }).returning({ id: calEvents.id });
    await db.insert(calAttendees).values({ accountId, eventId: event!.id, address: attendee, name: "Workshop guest", role: "required", answer: "accepted" });
    return { date: day, id: event!.id, connectionId: connection!.id };
  }
  return {
    kind: "api",
    mailboxId: () => mailboxId(),
    plantCalendarInvitation,
    async plantCaldavException(title) {
      const fixture = await plantCalendarInvitation(title);
      const { accountId } = account;
      const zone = "Europe/Zurich";
      const masterStart = Date.UTC(2026, 10, 6, 17);
      const recurrence = Date.UTC(2026, 10, 13, 17);
      const byEvent = and(eq(calEvents.accountId, accountId), eq(calEvents.id, fixture.id));
      await db.update(calConnections).set({ provider: "caldav", serverUrl: "http://127.0.0.1:8821" })
        .where(and(eq(calConnections.accountId, accountId), eq(calConnections.id, fixture.connectionId)));
      await db.delete(calAttendees)
        .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, fixture.id)));
      const [master] = await db.update(calEvents).set({
        organizer: null, organizerName: null, myAnswer: null, portableCopy: true,
        startKind: "zoned", startZone: zone, startLocal: "20261106T180000", startsAt: new Date(masterStart),
        endKind: "zoned", endZone: zone, endLocal: "20261108T110000", endsAt: null,
        repeatRule: "FREQ=WEEKLY",
      }).where(byEvent).returning({ calendarId: calEvents.calendarId });
      await db.insert(calEvents).values({
        accountId, calendarId: master!.calendarId, providerId: "workshop", uid: "workshop",
        recurrenceId: String(recurrence), occurrenceAt: new Date(recurrence), title, portableCopy: true, versionTag: '"1"',
        startKind: "zoned", startZone: zone, startLocal: "20261113T180000", startsAt: new Date(recurrence),
        endKind: "instant", endLocal: "20261115T100000Z", endsAt: new Date(Date.UTC(2026, 10, 15, 10)),
      });
    },

    async plant(spec) {
      const box = await mailboxId(spec.mailbox?.address);
      if (spec.conversations.some((conv) => conv.deleted)) {
        await db.insert(mailboxFolders).values({
          mailboxId: box, accountId: account.accountId, folder: "Trash",
        }).onConflictDoNothing();
        await db.update(mailboxes).set({ trashFolder: "Trash" }).where(eq(mailboxes.id, box));
      }
      const out: Planted[] = [];
      for (const rule of spec.rules ?? []) await seedRule(db, { accountId: account.accountId, match: rule.from.address, destination: FOLDER[rule.pile] });
      let age = spec.conversations.length * 10;
      for (const conv of spec.conversations) {
        const count = conv.letters ?? 1;
        const newest = new Date(now().getTime() - age * 60_000 - (conv.ageDays ?? 0) * 86_400_000);
        age -= 10;
        const folder = conv.folder ?? FOLDER[conv.pile];
        let folderId: string | undefined;
        if (conv.folder && !folder.startsWith("ohmail/")) {
          const [filed] = await db.insert(mailboxFolders).values({ accountId: account.accountId, mailboxId: box, folder })
            .returning({ id: mailboxFolders.id });
          folderId = filed!.id;
          const enabled = { foldersEnabledAt: now() };
          await db.insert(accountSettings).values({ accountId: account.accountId, ...enabled })
            .onConflictDoUpdate({ target: accountSettings.accountId, set: enabled });
        }
        const tagId = conv.tag ? (await db.insert(tags).values({ accountId: account.accountId, name: conv.tag, hue: "blue" })
          .returning({ id: tags.id }))[0]!.id : undefined;
        // Somebody waiting in the Screener is nobody the account knows yet.
        if (conv.pile !== "screener") await seedContact(db, { accountId: account.accountId, address: conv.from.address, name: conv.from.name });
        const threadId = await seedThread(db, {
          accountId: account.accountId, subject: conv.subject, lastMessageAt: newest,
          participants: [{ name: conv.from.name, address: conv.from.address }],
        });
        const ids: string[] = [];
        for (let i = 0; i < count; i += 1) {
          const last = i === count - 1;
          const { id } = await seedMessage(db, {
            accountId: account.accountId, mailboxId: box, threadId, subject: conv.subject,
            fromAddress: conv.from.address, folder: conv.deleted ? "Trash" : folder,
            date: new Date(newest.getTime() - (count - 1 - i) * 60_000),
            unread: last ? conv.unread ?? true : false,
            snippet: last ? (conv.text ?? "A short letter.").slice(0, 80) : "An earlier letter.",
          });
          // The helper seeds no sender name; the row is named by it.
          await db.update(messages).set({
            fromName: conv.from.name, ...(conv.deleted ? { deletedAt: now() } : {}),
            ...(conv.authVerdict ? { authVerdict: conv.authVerdict } : {}),
          }).where(eq(messages.id, id));
          if (conv.deleted) {
            await db.update(folderState).set({ trashedFrom: folder }).where(eq(folderState.messageId, id));
          }
          if (conv.triage) await db.insert(messageStates).values({
            accountId: account.accountId, messageId: id, state: conv.triage,
            bubbleUpAt: conv.triage === "bubbled_up" ? new Date(now().getTime() + 86_400_000) : null,
          });
          if (tagId) await db.insert(messageTags).values({ accountId: account.accountId, messageId: id, tagId });
          await seedBody(db, {
            messageId: id, text: last ? conv.text ?? "A short letter." : "An earlier letter.",
            html: last ? conv.html ?? null : null,
          });
          ids.push(id);
        }
        out.push({ from: conv.from.name, subject: conv.subject, messageIds: ids,
          ...(folderId === undefined ? {} : { folderId }), ...(tagId === undefined ? {} : { tagId }), });
      }
      if (spec.searchDocuments) await seedSearchDocuments(db, account.accountId);
      return out;
    },
  };
}

/**
 * Mail planted on a mail server and brought in by one pass of the worker. This bench has no mail
 * server yet; a journey that needs one says so (`needs: ["mail"]`) and fails until it does.
 */
export function mailPlanter(): Planter {
  return {
    kind: "mail",
    plant() {
      return Promise.reject(new Error("this bench plants no mail on a mail server yet (needs: mail)"));
    },
  };
}

/** Invented people for a planted world. */
export const PEOPLE = {
  ben: { name: "Ben Arnold", address: "ben@lichtgrat.example" },
  giulia: { name: "Giulia Ferrari", address: "giulia@terracotta-milano.example" },
  skylark: { name: "Skylark Notes", address: "mara@skylarknotes.example" },
  stranger: { name: "Lena Kaufmann", address: "lena@atelier-eichspan.example" },
} as const;
