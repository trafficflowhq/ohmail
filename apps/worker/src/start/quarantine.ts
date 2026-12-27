import { isImapBoundExceeded, type MailboxAdapter, ImapConnectionClosedError, MAX_PROVIDER_WAIT_MS, providerRefusal } from "@trafficflow/core/adapters/imap";
import { LeaseUnavailableError } from "@ohmail/organizer/lease";
import { breachSetAside } from "@ohmail/organizer/dead-letter";
import type { Tx } from "@trafficflow/db";
import { noteRefusedSignIn } from "@trafficflow/db/cloud";
import {
  type MailboxErrorPhase, classifyMailboxError, isProviderRefusal, markMailboxReadLimited,
  markMailboxProviderUnavailable, markMailboxFailed, mailboxErrorDetail, markMailboxConnected,
} from "../mailboxes.js";
import type { MailboxRuntime } from "../index.js";
import type { WorkerScope } from "./scope.js";

const CLOSE_GRACE_MS = 60_000;

/** Recognize a pending dial that ended or a closure reported by the adapter. */
export function imapCloseOf(err: unknown, reported?: unknown): unknown {
  const cause = err instanceof LeaseUnavailableError ? err.cause : err;
  const { code, reason } = (cause as { code?: unknown; reason?: unknown } | null | undefined) ?? {};
  if (cause instanceof ImapConnectionClosedError || code === "EIMAPCLOSED") return cause;
  // ImapFlow rejects an interrupted connect with a transport-specific code and carries a BYE reason if one arrived.
  if ((code === "ClosedAfterConnectText" || code === "ClosedAfterConnectTLS")
    && !reason && !isProviderRefusal(cause) && classifyMailboxError(cause, "attach") !== "auth") return cause;
  if (code === "NoConnection" || code === "EConnectionClosed") return reported;
  return undefined;
}

/** The worker's start function, one section: a failing mailbox set aside and taken back, and what a dropped connection means. */
export function quarantineSection(scope: WorkerScope): void {
    async function quarantineMailbox(
      mailboxId: string, accountId: string, reason: unknown, phase: MailboxErrorPhase, kickAsRead?: string | null,
    ): Promise<void> {
      const prev = scope.quarantine.get(mailboxId);
      const attempts = (prev?.attempts ?? 0) + 1;
      const code = classifyMailboxError(reason, phase);
      const bounded = isImapBoundExceeded(reason);
      const soft = bounded ? "read_limited" as const
        : isProviderRefusal(reason) ? "provider_unavailable" as const : null;
      // A provider's valid wait is a floor. The shorter retry ladder still applies to the
      // worker's own throttled and read-limited retries.
      const raw = (reason as { throttleReset?: unknown } | null | undefined)?.throttleReset;
      const refusal = providerRefusal(reason);
      const hint = typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
        ? Math.min(raw, MAX_PROVIDER_WAIT_MS) : refusal?.alert ? refusal.wait : 0;
      const limit = bounded || hint > 0
        ? Math.min(scope.retryBaseMs * 16, scope.retryMaxMs) : scope.retryMaxMs;
      const wait = Math.max(Math.min(scope.backoffFor(attempts), limit),
        soft === "provider_unavailable" ? Math.min(hint, scope.retryMaxMs) : Math.min(hint, limit));
      const at = new Date();
      const retryAt = at.getTime() + wait;
      scope.quarantine.set(mailboxId, {
        attempts, retryAt,
        reason: reason instanceof Error ? reason.message : String(reason),
        persisted: false,
      });
      try {
        // Mail migration 0039: the same statement now also records WHEN. That is what makes this backoff
        // survive a restart and — the point of the column — releasable by an operator, because
        // until now the only exits from quarantine were the ladder expiring and a redeploy.
        const opts = { fence: scope.fence, retryAfter: new Date(retryAt), kickAsRead, preserveOrganizerFolderBlock: true, now: at };
        const written = soft === "read_limited"
          ? await markMailboxReadLimited(scope.forAccount(accountId).db, mailboxId, opts)
          : soft === "provider_unavailable"
          ? await markMailboxProviderUnavailable(scope.forAccount(accountId).db, mailboxId, opts)
          : await markMailboxFailed(
            scope.forAccount(accountId).db, mailboxId, { code, detail: mailboxErrorDetail(reason) },
            opts,
          );
        // Only a write that LANDED lets the column govern this mailbox. Re-read from the map
        // rather than closed over: the entry could have been dropped by a roster pass while this
        // write was in flight, and resurrecting it here would re-quarantine a mailbox that has
        // left the duty.
        if (written) {
          const held = scope.quarantine.get(mailboxId);
          if (held) held.persisted = true;
        }
        if (written && soft) scope.noteBlock(scope.readLimited, mailboxId, soft);
        if (written && !soft && code === "auth") await noteRefused(mailboxId, accountId, at);
        if (!written) {
          scope.quarantine.delete(mailboxId);
          // A newer sign-in, a disconnect or a leader change supersedes this attempt.
          scope.log.info("mailbox_failure_write_fenced", {
            mailboxId, accountId, errorCode: code,
            reason: "the mailbox changed or this instance no longer leads the shard",
          });
        }
      } catch (err) {
        scope.log.error("mailbox_failure_write_failed", {
          mailboxId, accountId, errorCode: code, err,
          reason: "the mailbox is quarantined in memory but its row could not record why",
        });
      }
      // `errorCode` is the code that was WRITTEN, so a bounded refusal reports none: the row
      // carries `sync_blocked_reason` instead, and naming `sync` here would send a reader looking
      // for an `error_code` the row does not hold. The event and its level are unchanged — the
      // backoff is real either way, and four suites read this line's `attempts`/`retryInMs`.
      scope.log.error("mailbox_quarantined", {
        mailboxId, accountId, attempts, retryInMs: wait, err: reason,
        ...(soft ? { syncBlockedReason: soft } : { errorCode: code }),
        ...(bounded ? { ceiling: reason.bound, ceilingLimit: reason.limit } : {}),
      });
    }

    /**
     * Note one try the provider refused, at its own time, for the mail and the operators' alert about a refused
     * sign-in (cloud 0114). Only where a plan is metered: nobody reads it elsewhere. Bookkeeping, so its failure is
     * one line: the next refused try is noted again, and the lifecycle pass makes up for a missing one.
     */
    async function noteRefused(mailboxId: string, accountId: string, at: Date): Promise<void> {
      if (!scope.spend) return;
      try {
        await noteRefusedSignIn(scope.forAccount(accountId).db as unknown as Tx, { accountId, mailboxId, at });
      } catch (err) {
        scope.log.warn("refused_sign_in_note_failed", { mailboxId, accountId, err, reason: "the refused try could not be noted; the next one is" });
      }
    }

    /**
     * Persist a VERIFIED recovery, and never let its failure tear down a working mailbox.
     *
     * A successful sync clears any failure. During attach, passing the kick stamp clears an
     * authentication failure once the login succeeds. A later sync can still report its own failure.
     * If the database write fails, a serving mailbox's roster pass retries it.
     */
    async function markRecovered(
      mb: { mailboxId: string; accountId: string }, authKickAsRead?: string | null,
    ): Promise<void> {
      try {
        const written = await markMailboxConnected(
          scope.forAccount(mb.accountId).db, mb.mailboxId, { fence: scope.fence, authKickAsRead, preserveOrganizerFolderBlock: true },
        );
        if (!written) {
          // The disconnect case is the one that matters here: a recovery that began from an
          // `error` snapshot must not resurrect a mailbox the user has since disconnected, and
          // must not overwrite a replacement leader's view of it. `reconcileRoster` detaches
          // the runtime on its next pass.
          scope.log.info("mailbox_recovery_write_fenced", {
            mailboxId: mb.mailboxId, accountId: mb.accountId,
            reason: "the mailbox is disabled or this instance no longer leads the shard",
          });
          return;
        }
        if (authKickAsRead !== undefined) scope.quarantine.delete(mb.mailboxId);
        scope.log.info("mailbox_recovered", {
          mailboxId: mb.mailboxId, accountId: mb.accountId, status: "connected",
        });
      } catch (err) {
        scope.log.error("mailbox_status_write_failed", {
          mailboxId: mb.mailboxId, accountId: mb.accountId, err,
          reason: "mailbox recovered but its status row could not be updated — the next roster " +
            "pass retries this while the mailbox stays attached and serving",
        });
      }
    }

    const recoverableReadBreaches = new WeakSet<object>();
    const closedOwed = new Map<string, MailboxRuntime>();
    const runtimeCloses = new WeakMap<MailboxRuntime, { reason: unknown; seenAt: number }>();
    const connectionFaults = new WeakMap<MailboxRuntime, { err: unknown }>();
    const closeGrace = new Map<string, { expiresAt: number; retryPending: boolean }>();

    function grantCloseRetry(mailboxId: string, accountId: string, seenAt = performance.now()): boolean {
      if (seenAt < (closeGrace.get(mailboxId)?.expiresAt ?? 0)) return false;
      closeGrace.set(mailboxId, { expiresAt: seenAt + CLOSE_GRACE_MS, retryPending: true });
      scope.log.info("mailbox_connection_closed", { mailboxId, accountId });
      return true;
    }

    function noteImapClose(rt: MailboxRuntime, err: unknown): boolean {
      const previous = runtimeCloses.get(rt);
      const close = imapCloseOf(err, previous?.reason);
      if (close === undefined || connectionFaults.has(rt)) return false;
      if (!previous) {
        runtimeCloses.set(rt, { reason: close, seenAt: performance.now() });
        closedOwed.set(rt.mailboxId, rt);
        scope.nudgeCycle();
      }
      return true;
    }

    // Called on the serial queue or between cycle turns when no lane is using this adapter.
    async function detachClosedConnection(rt: MailboxRuntime): Promise<void> {
      const { mailboxId, accountId } = rt;
      if (closedOwed.get(mailboxId) !== rt) return;
      closedOwed.delete(mailboxId);
      if (scope.stopped || scope.runtimes.get(mailboxId) !== rt) return;
      const fault = connectionFaults.get(rt);
      if (fault) {
        // The visit has finished deciding whether it retained the failed read.
        const { err } = fault;
        const progress = (typeof err === "object" && err !== null && recoverableReadBreaches.has(err))
          || breachSetAside(err, rt.deps.deadLetters);
        await scope.detach(rt, progress
          ? "the cycle checkpointed before the connection retired; the next roster pass re-attaches it"
          : "the provider connection emitted an error");
        if (!scope.stopped && !progress) await quarantineMailbox(mailboxId, accountId, err, "sync");
        return;
      }
      const close = runtimeCloses.get(rt);
      await scope.detach(rt, close
        ? "the provider connection closed"
        : "the cycle checkpointed before the connection retired");
      if (scope.stopped) return;
      if (close && !grantCloseRetry(mailboxId, accountId, close.seenAt)) {
        await quarantineMailbox(mailboxId, accountId, close.reason, "sync");
      } else {
        scope.requestRoster();
      }
    }

    function handleConnectionError(
      mailboxId: string, accountId: string, err: unknown, raisedOn: MailboxAdapter | null = null,
    ): void {
      if (scope.stopped) return;
      const atError = scope.runtimes.get(mailboxId);
      // An attaching adapter reports to its own ticket. Events from a retired adapter cannot
      // affect the replacement.
      if (raisedOn !== null && atError?.adapter !== raisedOn) {
        scope.attachPool.noteLost(mailboxId, raisedOn, err);
        if (imapCloseOf(err) === undefined) {
          scope.log.error("mailbox_connection_error", {
            mailboxId, accountId, err,
            reason: "a connection outside the rotation failed",
          });
        }
        return;
      }
      if (imapCloseOf(err) !== undefined) {
        if (!atError || !noteImapClose(atError, err)) return;
      } else {
        scope.log.error("mailbox_connection_error", { mailboxId, accountId, err });
        if (!atError || connectionFaults.has(atError)) return;
        // A socket can emit an error and then close. Keep the first fault
        // and stop accepting requests on this connection immediately.
        connectionFaults.set(atError, { err });
        closedOwed.set(mailboxId, atError);
        scope.nudgeCycle();
      }
      void scope.serialize(() => detachClosedConnection(atError)).catch((err: unknown) => {
        scope.log.error("connection_error_handling_failed", { mailboxId, accountId, err });
      });
    }
    scope.quarantineMailbox = quarantineMailbox;
    scope.markRecovered = markRecovered;
    scope.recoverableReadBreaches = recoverableReadBreaches;
    scope.closedOwed = closedOwed;
    scope.closeGrace = closeGrace;
    scope.grantCloseRetry = grantCloseRetry;
    scope.noteImapClose = noteImapClose;
    scope.detachClosedConnection = detachClosedConnection;
    scope.handleConnectionError = handleConnectionError;
}
