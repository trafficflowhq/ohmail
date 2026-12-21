/**
 * ONE CONVERSATION OF TWELVE LETTERS THAT ALL MATCH, beside a few others: the case where Search drew
 * one conversation as a dozen rows. Shared by the PGlite and phone-store file and the real Postgres one.
 *
 *   A  "R&R: Mails und Fernquell"     twelve letters, an hour apart, the account's own replies in Sent Items,
 *                                  the four oldest unread, and a newest thirteenth letter that does not
 *                                  match the words (it must never stand for the conversation).
 *   B  "Versand-Länder Fernquell"     four letters, its newest the newest match of all; one unread.
 *   C  "Umstellung Webshop Fernquell" three letters, one of them the account's own.
 *   R, Q                           two letters with no thread, each its own conversation.
 *   three letters about something else.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { folderState, messages, threads } from "@trafficflow/db";
import { searchIndexBackfillPass } from "@trafficflow/core/mail";

export const WORD = "fernquell";
export const ME = "mila@lichtgrat.example";
export const BASE_AT = Date.UTC(2026, 6, 20, 6);
const HOUR = 3_600_000;

/** Every handle the two files seed with: drizzle's insert, update and the backfill's own handle. */
type AnyDb = any;

export interface Letter {
  readonly id: string;
  readonly at: number;
  readonly conv: "A" | "B" | "C" | "R" | "Q" | "N";
  readonly from: string;
  readonly folder: string;
  readonly unread: boolean;
  /** The words match it. */
  readonly matches: boolean;
}

export interface Seeded {
  readonly letters: readonly Letter[];
  readonly threadOf: Readonly<Record<"A" | "B" | "C", string>>;
}

async function letter(db: AnyDb, accountId: string, mailboxId: string, o: {
  subject: string; from: string; at: number; folder: string; unread: boolean; threadId: string | null; messageId?: string;
}): Promise<string> {
  const mid = o.messageId ?? `<${randomUUID()}@fixture.example>`;
  const [m] = await db.insert(messages).values({
    accountId, mailboxId, messageIdHeader: mid, bodyHash: randomUUID(), dedupKey: `mid:${randomUUID()}`,
    subject: o.subject, fromAddress: o.from, date: new Date(o.at), nativeLocator: { folder: o.folder, ref: `1:${randomUUID()}` },
    snippet: o.subject, unread: o.unread,
  }).returning();
  if (o.threadId !== null) await db.update(messages).set({ threadId: o.threadId }).where(eq(messages.id, m!.id));
  await db.insert(folderState).values({
    messageId: m!.id, accountId, desiredFolder: o.folder, observedFolder: o.folder,
    lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
  });
  return m!.id as string;
}

export async function newThread(db: AnyDb, accountId: string, subject: string): Promise<string> {
  const [t] = await db.insert(threads).values({ accountId, subject }).returning();
  return t!.id as string;
}

/** A letter in a thread of the caller's, for the duplicate cases. */
export function seedLetter(db: AnyDb, accountId: string, mailboxId: string, o: {
  subject: string; from: string; at: number; folder?: string; unread?: boolean; threadId: string | null; messageId?: string;
}): Promise<string> {
  return letter(db, accountId, mailboxId, { folder: "INBOX", unread: false, ...o });
}

export async function seedScreenshotCase(db: AnyDb, accountId: string, mailboxId: string): Promise<Seeded> {
  const out: Letter[] = [];
  const A = await newThread(db, accountId, "R&R: Mails und Fernquell");
  const B = await newThread(db, accountId, "Versand-Länder Fernquell");
  const C = await newThread(db, accountId, "Umstellung Webshop Fernquell");
  const add = async (conv: Letter["conv"], threadId: string | null, subject: string, from: string, hours: number,
    o: { folder?: string; unread?: boolean; matches?: boolean } = {}): Promise<void> => {
    const at = BASE_AT + hours * HOUR;
    const folder = o.folder ?? (from === ME ? "Sent Items" : "INBOX");
    const unread = o.unread ?? false;
    const id = await letter(db, accountId, mailboxId, { subject, from, at, folder, unread, threadId });
    out.push({ id, at, conv, from, folder, unread, matches: o.matches ?? true });
  };
  for (let k = 0; k < 12; k++) {
    const own = k % 2 === 1;
    await add("A", A, `${k === 0 ? "" : k % 3 === 0 ? "AW: Re: " : "Re: "}R&R: Mails und Fernquell`, own ? ME : "nora@fernquell.example", k,
      { unread: k < 4 });
  }
  // The conversation's newest letter does not carry the words: it is never the one that stands for it.
  await add("A", A, "Re: Termin am Freitag", "kalender@lichtgrat.example", 12, { matches: false });
  await add("B", B, "Versand-Länder Fernquell", "ops@waldkraut.example", 2.5);
  await add("B", B, "Re: Versand-Länder Fernquell", "ops@waldkraut.example", 5.5, { unread: true });
  await add("B", B, "Re: Versand-Länder Fernquell", "ops@waldkraut.example", 8.5);
  await add("B", B, "Re: Versand-Länder Fernquell", "ops@waldkraut.example", 20);
  await add("C", C, "Umstellung Webshop Fernquell", "shop@waldkraut.example", 3.25);
  await add("C", C, "Re: Umstellung Webshop Fernquell", ME, 6.25);
  await add("C", C, "Re: Umstellung Webshop Fernquell", "shop@waldkraut.example", 9.25);
  await add("R", null, "Fernquell Rechnung Juli", "nora@fernquell.example", 10.5, { unread: true });
  await add("Q", null, "Fernquell Anfrage", "info@fernquell.example", 1.5);
  for (let i = 0; i < 3; i++) await add("N", null, `Wochenplan ${i}`, "team@lichtgrat.example", 30 + i, { matches: false });
  await searchIndexBackfillPass({ db: db as never, accountId });
  return { letters: out, threadOf: { A, B, C } };
}

/** The conversation key of a seeded letter, as core writes it. */
export function keyOf(s: Seeded, l: Letter): string {
  return l.conv === "A" || l.conv === "B" || l.conv === "C" ? s.threadOf[l.conv] : `msg:${l.id}`;
}

/** The matching letters of one conversation. */
export function membersOf(s: Seeded, conv: Letter["conv"], keep: (l: Letter) => boolean = () => true): Letter[] {
  return s.letters.filter((l) => l.conv === conv && l.matches && keep(l));
}
