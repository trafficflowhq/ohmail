import { eq } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import {
  inPlaneRounds, isMetered, PARKED_READ_CONCURRENCY, UNMETERED_ACCESS,
  type AccessVerdict, type EntitlementsComposition, type PlaneReadBound,
} from "./entitlements-port.js";
import { refusedForAnHour, standingRefusals } from "./refused-sign-in.js";
import { alertRoster } from "./roster-db.js";
import { mailboxSignInRefusals as refusals } from "./schema-cloud.js";
import { mailboxes } from "./schema-mail.js";

/** One paying account whose mailboxes are refused, one of them for an hour: counts, closed words and an instant. */
export interface RefusedSignInAccount {
  accountId: string;
  mailboxes: number;
  /** The provider presets, as {@link PROVIDER_CLASSES} names them, sorted. */
  providers: readonly string[];
  /** When the first of those refused for an hour was refused; another one's age is not theirs. */
  since: Date;
}

/** `read < total`: an account whose plan could not be asked is not read, never "not paying". */
export interface RefusedSignInReading { refused: readonly RefusedSignInAccount[]; read: number; total: number }
export type RefusedSignInsReader = (db: Tx, now: Date) => Promise<RefusedSignInReading>;

/** The presets an alert may name. The column can hold any word a client sent; every other one is `other`. */
const PROVIDER_CLASSES: ReadonlySet<string> = new Set([
  "gmail", "microsoft", "icloud", "yahoo", "fastmail", "gmx", "infomaniak", "webde", "tonline", "bluewin",
]);

/** The rule's bound on the entitlements program, the storage rule's own shape. */
export const REFUSED_SIGN_IN_READ_BOUND: PlaneReadBound = { boundMs: 3_000, faultCeiling: PARKED_READ_CONCURRENCY };

/** Open, and not on trial. */
const pays = (v: AccessVerdict): boolean => v.ok && v.lifecycle !== undefined && v.lifecycle.state !== "trialing";

/** WHOSE MAILBOXES ARE REFUSED, among the accounts that pay. `null` on an unmetered host: nobody pays there. */
export function refusedSignInsOf(
  entitlements: EntitlementsComposition, bound: PlaneReadBound = REFUSED_SIGN_IN_READ_BOUND,
): RefusedSignInsReader | null {
  if (!isMetered(entitlements)) return null;
  return async (db, now) => {
    const rows = await alertRoster(db).select({
      accountId: refusals.accountId, provider: mailboxes.provider,
      firstRefusedAt: refusals.firstRefusedAt, lastRefusedAt: refusals.lastRefusedAt,
    }).from(refusals).innerJoin(mailboxes, eq(mailboxes.id, refusals.mailboxId)).where(standingRefusals());
    const byAccount = new Map<string, { mailboxes: number; providers: Set<string> }>();
    const ripe = new Map<string, Date>();
    for (const { accountId, provider, firstRefusedAt, lastRefusedAt } of rows) {
      const first = ripe.get(accountId);
      if (refusedForAnHour({ firstRefusedAt, lastRefusedAt }) && (first === undefined || firstRefusedAt < first)) ripe.set(accountId, firstRefusedAt);
      const of = byAccount.get(accountId) ?? { mailboxes: 0, providers: new Set<string>() };
      of.mailboxes += 1;
      of.providers.add(PROVIDER_CLASSES.has(provider) ? provider : "other");
      byAccount.set(accountId, of);
    }
    const ids = [...ripe.keys()].sort();
    const { answered } = await inPlaneRounds(entitlements, ids, (id) => entitlements.access(id), bound);
    const said = answered.filter(([, v]) => v !== UNMETERED_ACCESS);
    return {
      refused: said.filter(([, v]) => pays(v)).map(([accountId]) => {
        const { providers, ...of } = byAccount.get(accountId)!;
        return { accountId, ...of, providers: [...providers].sort(), since: ripe.get(accountId)! };
      }),
      read: said.length, total: ids.length,
    };
  };
}
