import type { EnabledMailbox } from "../mailboxes.js";

/** `account/mailbox` ids for a log line, bounded so one bad config cannot flood the log. */
export function sample(mbs: readonly EnabledMailbox[], n = 3): string {
  const head = mbs
    .slice(0, n)
    .map((m) => `${m.accountId}/${m.mailboxId}`)
    .join(", ");
  return mbs.length > n ? `${head} (+${mbs.length - n} more)` : head;
}
