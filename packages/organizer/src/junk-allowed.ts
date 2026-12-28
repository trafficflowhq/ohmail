import { epochOf, parseRef, sameEpoch, type MailboxAdapter } from "@trafficflow/core/adapters/imap";
import {
  authVerdictFromHeaders,
  normalizeMime,
  type CycleSignatures,
  type Logger,
} from "@trafficflow/core/mail";
import { junkLiftSince, type JunkLiftScope, type WorkerRepo } from "@trafficflow/core/adapters/drizzle-repo";

/**
 * THE LETTERS OF THE LAST DAYS THAT LIE IN JUNK AGAINST THE PERSON'S OWN RULE (`core/adapters/junk-allowed.ts`):
 * stored before ohmail answered them on arrival, while this install only read the mailbox, or while the sender's
 * name server did not answer. A new letter is answered as it is stored and is none of this pass's. Desired-state
 * only: the visit's reconcile makes the moves. A letter whose provider said nothing about its sender is read again
 * from Junk and its own signature checked, as a new one is; what it proves is recorded, and the one lift does the rest.
 */

/** How often a mailbox's Junk is looked through. */
export const JUNK_LIFT_EVERY_MS = 60 * 60 * 1000;
/** Letters one run reads again to check their signature, and how many one FETCH holds. */
export const JUNK_SIGNATURES_PER_RUN = 20;
const FETCH_CHUNK = 4;
/** The largest letter the signature check reads (`dkim.ts#MAX_SIGNED_BYTES`). */
const MAX_BYTES = 4 * 1024 * 1024;

/** mailboxId → when its last run ended, and the letters whose signature was judged for good: process memory only. */
const ranAt = new Map<string, number>();
const judged = new Map<string, Set<string>>();

export function junkLiftDue(mailboxId: string, now: number): boolean {
  return now - (ranAt.get(mailboxId) ?? -Infinity) >= JUNK_LIFT_EVERY_MS;
}

export interface JunkAllowedDeps {
  repo: WorkerRepo;
  adapter: MailboxAdapter;
  accountId: string;
  mailboxId: string;
  junkFolder: string | null;
  ohboxPolicy?: JunkLiftScope["ohboxPolicy"];
  /** The cycle's signature check and its lookup budget; `null`: nothing is read again. */
  signatures: CycleSignatures | null;
  trustedAuthservIds: ReadonlySet<string>;
  /** The cycle's fenced group: every write rides it, and no network call does. */
  write: <T>(fn: (r: WorkerRepo) => Promise<T>) => Promise<T>;
  log?: Logger;
  now?: () => Date;
}

/** One run, when it is due. Answers how many letters go home. */
export async function junkAllowedPass(deps: JunkAllowedDeps): Promise<number> {
  const { repo, mailboxId, accountId, junkFolder, ohboxPolicy } = deps;
  const now = (deps.now ?? (() => new Date()))();
  if (!junkLiftDue(mailboxId, now.getTime())) return 0;
  const since =
    junkFolder === null || repo.liftAllowedFromJunk === undefined
      ? undefined
      : await junkLiftSince(repo, mailboxId, now);
  let moved = 0;
  if (junkFolder !== null && since !== undefined) {
    const scope: JunkLiftScope = {
      accountId,
      mailboxId,
      junkFolder,
      since,
      now,
      ...(ohboxPolicy ? { ohboxPolicy } : {}),
    };
    const lift = () => deps.write(async (r) => (await r.liftAllowedFromJunk?.(scope)) ?? 0);
    moved = await lift();
    // The clock runs from here: a mail server that will not read a letter again is asked in an hour, not every visit.
    ranAt.set(mailboxId, now.getTime());
    if ((await confirmSenders(deps, scope)) > 0) moved += await lift();
  }
  ranAt.set(mailboxId, now.getTime());
  if (moved > 0) deps.log?.info("junk_allowed_lifted", { mailboxId, accountId, moved });
  return moved;
}

/** Reads the letters again whose sender nobody confirmed, and records each one its own signature confirms. */
async function confirmSenders(deps: JunkAllowedDeps, scope: JunkLiftScope): Promise<number> {
  const { repo, adapter, signatures, mailboxId, accountId } = deps;
  if (signatures === null || adapter.fetchByUid === undefined || repo.junkLettersToConfirm === undefined)
    return 0;
  const done = judged.get(mailboxId) ?? new Set<string>();
  judged.set(mailboxId, done);
  const due = (await repo.junkLettersToConfirm(scope))
    .filter((l) => !done.has(l.messageId))
    .slice(0, JUNK_SIGNATURES_PER_RUN);
  let confirmed = 0;
  for (let i = 0; i < due.length && signatures.budget.remainingMs > 0; i += FETCH_CHUNK) {
    const letters = due.slice(i, i + FETCH_CHUNK);
    const found = await adapter.fetchByUid(
      scope.junkFolder,
      letters.map((l) => parseRef(l.ref).uid),
      { maxBytes: MAX_BYTES },
    );
    for (const letter of letters) {
      const at = parseRef(letter.ref);
      // A renumbered folder's UID names another letter: the scan re-learns the place first.
      if (!sameEpoch(epochOf(found.uidValidity), epochOf(at.uidValidity))) continue;
      const raw = found.creates.find((c) => parseRef(c.locator.ref).uid === at.uid)?.raw;
      const msg = raw === undefined ? null : await normalizeMime(raw).catch(() => null);
      if (
        raw === undefined ||
        msg === null ||
        msg.from.address.toLowerCase() !== letter.fromAddress.toLowerCase()
      ) {
        done.add(letter.messageId);
        continue;
      }
      let verdict: string = authVerdictFromHeaders(msg.headers, msg.from.address, deps.trustedAuthservIds);
      if (verdict === "unavailable") {
        const checked = await signatures.check(raw, msg, signatures.budget);
        deps.log?.info("dkim_local", { reason: checked.reason });
        // No answer to the lookup is no judgement: the next run asks again.
        if (checked.reason === "key_budget" || checked.reason === "key_error") continue;
        verdict = checked.verdict;
      }
      done.add(letter.messageId);
      if (verdict !== "pass") continue;
      await deps.write(async (r) => {
        await r.confirmJunkSender?.(accountId, letter.messageId);
      });
      confirmed++;
    }
  }
  return confirmed;
}
