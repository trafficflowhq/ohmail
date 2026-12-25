import { ImapAdapter, type MailboxAdapter } from "@trafficflow/core/adapters/imap";
import type { FolderSkipMemory, FolderSkipPort } from "@trafficflow/core/adapters/imap-types";
import type { Logger } from "@trafficflow/core";
import { meter } from "../cost-meter.js";

/**
 * Mailboxes whose server hid a change from the short cut while it was on. Each is walked in full
 * until the process ends: a reconnect or a leadership change is no reason to trust it again.
 */
const distrusted = new Set<string>();
const warnedUntil = new Map<string, number>();
/** When each folder of a mailbox was last read in full, over reconnects. A new process reads them all first. */
const memories = new Map<string, FolderSkipMemory>();

/**
 * The worker's half of `TF_FOLDER_SKIP` for one mailbox: the mode in force, the counts by provider
 * family, and what a change the short cut would have missed costs it.
 */
export function folderSkipPort(
  mode: "shadow" | "on", box: { mailboxId: string; accountId: string },
  adapter: () => MailboxAdapter | null, log: Pick<Logger, "warn">,
): FolderSkipPort {
  const { mailboxId, accountId } = box;
  const inForce = () => (distrusted.has(mailboxId) ? "shadow" : mode);
  const memory = memories.get(mailboxId) ?? { swept: new Map(), proofs: new Map() };
  memories.set(mailboxId, memory);
  return {
    mode: inForce,
    // Never the wall clock: one set back would put every folder's next full read off by as much.
    now: () => performance.now(),
    memory,
    note(event) {
      const live = adapter();
      const provider = live instanceof ImapAdapter ? live.workerCapabilities().family : "other";
      meter()?.folderSkip(provider, event);
      if (event !== "missed") return;
      const was = inForce();
      if (mode === "on") distrusted.add(mailboxId);
      const now = Date.now();
      if (was === "shadow" && now < (warnedUntil.get(mailboxId) ?? 0)) return;
      warnedUntil.set(mailboxId, now + 60 * 60_000);
      log.warn("folder_skip_missed", {
        mailboxId, accountId, kind: provider, mode: was,
        reason: was === "on"
          ? "a folder left closed held a change its server did not state — this mailbox is walked in full until restart"
          : "a folder the short cut would have left closed held a change its server did not state",
      });
    },
  };
}
