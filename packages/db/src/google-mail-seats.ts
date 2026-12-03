import { and, eq, sql } from "drizzle-orm";
import { throttleKeysFor, throttleKeysForVersion } from "./auth-throttle-keys.js";
import { dialect } from "./dialect/index.js";
import { authEvents } from "./schema-cloud.js";
import { mailboxes, mailboxCredentials } from "./schema-mail.js";
import type { Tx } from "./change-log.js";

/**
 * GMAIL BY "SIGN IN WITH GOOGLE", COUNTED. The exchange is the provider's grant event, even when
 * ohmail later refuses the plan, cap, probe or refresh-token outcome. The event keeps only a
 * HMAC-keyed address digest and survives account erasure by replacing the digest with a random
 * tombstone. Existing
 * mailbox rows remain a compatibility source until every grant made before this event was added
 * has either been disconnected or recorded again.
 */
export const GOOGLE_MAIL_SIGN_IN_EVENT = "google_mail_seat";
export const GOOGLE_MAIL_SIGN_IN_CAP = 100;
/** Where the staff console starts warning that the cap is near. */
export const GOOGLE_MAIL_SIGN_IN_WARN_AT = 80;
/** One transaction-scoped lock serializes the last free seat across accounts. */
export const GOOGLE_MAIL_SEAT_LOCK_CLASS = 420_727_021;

export interface GoogleMailSeatKeyProvider {
  deriveSubkey(info: string): Buffer;
  currentKeyVersion(): number;
  deriveSubkeyForVersion?(version: number, info: string): Buffer;
  loadedKeyVersions?(): readonly number[];
}
const versionsOf = (keyProvider: GoogleMailSeatKeyProvider): readonly number[] =>
  keyProvider.loadedKeyVersions?.() ?? [keyProvider.currentKeyVersion()];
const seatKey = (keyProvider: GoogleMailSeatKeyProvider, address: string, version: number): string =>
  version === keyProvider.currentKeyVersion()
    ? throttleKeysFor(keyProvider).address(address.trim().toLowerCase())
    : throttleKeysForVersion(keyProvider, version).address(address.trim().toLowerCase());
const eventName = (version: number, key: string): string => `${GOOGLE_MAIL_SIGN_IN_EVENT}:v${version}:${key}`;
const eventSeatKey = (event: string): string | null => {
  const tombstone = new RegExp(`^${GOOGLE_MAIL_SIGN_IN_EVENT}:erased:([0-9a-f-]{36})$`).exec(event);
  if (tombstone) return tombstone[1]!;
  const match = new RegExp(`^${GOOGLE_MAIL_SIGN_IN_EVENT}:v([1-9][0-9]*):([0-9a-f]{32})$`).exec(event);
  return match ? match[2]! : null;
};

const oauthCredential = and(
  eq(mailboxes.provider, "gmail"),
  eq(mailboxes.authKind, "oauth"),
  eq(mailboxCredentials.transport, "imap"),
);

async function seatKeys(db: Tx, keyProvider?: GoogleMailSeatKeyProvider): Promise<Set<string>> {
  const events = await db.select({ event: authEvents.event }).from(authEvents)
    .where(sql`${authEvents.event} like ${`${GOOGLE_MAIL_SIGN_IN_EVENT}:%`}`);
  const eventKeys = new Set(events.flatMap((r) => typeof r.event === "string" ? [eventSeatKey(r.event)] : [])
    .filter((key): key is string => key !== null));
  const rows = await db.select({ address: mailboxes.address }).from(mailboxes)
    .innerJoin(mailboxCredentials, eq(mailboxCredentials.mailboxId, mailboxes.id))
    .where(oauthCredential);
  return new Set([
    ...eventKeys,
    ...rows.map((r) => {
      if (keyProvider === undefined) return `address:${r.address.trim().toLowerCase()}`;
      const keys = versionsOf(keyProvider).map((version) => seatKey(keyProvider, r.address, version));
      return keys.find((key) => eventKeys.has(key)) ?? seatKey(keyProvider, r.address, keyProvider.currentKeyVersion());
    }),
  ]);
}

/** Distinct Gmail addresses whose provider grant is known to this project. */
export async function googleMailSignInsUsed(db: Tx, keyProvider?: GoogleMailSeatKeyProvider): Promise<number> {
  return (await seatKeys(db, keyProvider)).size;
}

/** Does this address already consume a project seat, including a retained grant event? */
export async function googleMailSignInHeld(
  db: Tx, address: string, keyProvider?: GoogleMailSeatKeyProvider,
): Promise<boolean> {
  if (keyProvider !== undefined) {
    const keys = versionsOf(keyProvider).map((version) => eventName(version, seatKey(keyProvider, address, version)));
    const rows = await db.select({ one: sql<number>`1` }).from(authEvents)
      .where(sql`${authEvents.event} in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`).limit(1);
    if (rows.length > 0) return true;
  }
  const current = await db.select({ one: sql<number>`1` }).from(mailboxes)
    .innerJoin(mailboxCredentials, eq(mailboxCredentials.mailboxId, mailboxes.id))
    .where(and(oauthCredential, sql`lower(${mailboxes.address}) = lower(${address})`)).limit(1);
  return current.length > 0;
}

/** Check the cap while holding the project-wide lock. */
export async function googleMailSeatsTakenLocked(
  tx: Tx, cap: number | undefined, keyProvider: GoogleMailSeatKeyProvider,
): Promise<boolean> {
  await dialect(tx).advisoryLock(tx, GOOGLE_MAIL_SEAT_LOCK_CLASS, "google-mail");
  return cap !== undefined && await googleMailSignInsUsed(tx, keyProvider) >= cap;
}

/** Record the provider grant and return the post-grant cap decision. */
export async function recordGoogleMailSignIn(
  tx: Tx, accountId: string, address: string, now: Date, cap: number | undefined,
  keyProvider: GoogleMailSeatKeyProvider,
): Promise<{ held: boolean; full: boolean }> {
  await dialect(tx).advisoryLock(tx, GOOGLE_MAIL_SEAT_LOCK_CLASS, "google-mail");
  const versions = versionsOf(keyProvider);
  const events = versions.map((version) => eventName(version, seatKey(keyProvider, address, version)));
  const [event] = await tx.select({ one: sql<number>`1` }).from(authEvents)
    .where(sql`${authEvents.event} in (${sql.join(events.map((value) => sql`${value}`), sql`, `)})`).limit(1);
  const held = event !== undefined || await googleMailSignInHeld(tx, address);
  const usedBefore = await googleMailSignInsUsed(tx, keyProvider);
  if (event === undefined) {
    const version = keyProvider.currentKeyVersion();
    await tx.insert(authEvents).values({ accountId, event: eventName(version, seatKey(keyProvider, address, version)), at: now });
  }
  return { held, full: cap !== undefined && !held && usedBefore >= cap };
}
