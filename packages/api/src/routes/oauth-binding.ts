import { mailboxes, type Tx } from "@trafficflow/db";
import { and, eq, ne } from "drizzle-orm";
import { ServiceError } from "@trafficflow/services/mail";
import type { ApiDeps } from "../deps.js";

/**
 * WHAT A MAILBOX'S PROVIDER SIGN-IN IS BOUND TO, one rule for Google's door and Microsoft's: the session that
 * started it, and the mailbox it was started for. A consent outlives neither, so a return after another sign-in
 * to ohmail, for a mailbox disconnected meanwhile, or by another address than the chosen mailbox's changes
 * nothing. The mailbox is the row by its id: one connected again meanwhile in the same session is that mailbox.
 * Read here before the provider is asked; `connectOAuth`'s `startedFor` asks both once more under the write's
 * own locks.
 */

/** The provider as the sentences name it. */
type Provider = "Google" | "Microsoft";

/** The client words a refusal by `reason`; `provider` tells it whose, where Google's return says so itself. */
const refused = (provider: Provider, reason: string, sentence: string): ServiceError => new ServiceError(
  "validation_failed", 409, sentence,
  provider === "Microsoft" ? { reason, provider: "microsoft" } : { reason },
);

export const mailboxGone = (provider: Provider): ServiceError => refused(provider, "mailbox_gone",
  `The mailbox this ${provider} sign-in was for is no longer connected, so nothing was changed.`);

export const sessionChanged = (provider: Provider): ServiceError => refused(provider, "session_changed",
  `You signed in to ohmail again after starting this ${provider} sign-in, so nothing was changed. Start it again.`);

/**
 * Microsoft answers with the account's primary sign-in name: a mailbox connected under another name of the same
 * account is refused here every time, so its sentence says the way on as well.
 */
export const addressMismatch = (provider: Provider): ServiceError => refused(provider, "oauth_address_mismatch",
  provider === "Microsoft"
    ? "Microsoft signed in a different address from this mailbox's, so nothing was changed. Choose this mailbox's account, or add the other address as a mailbox of its own."
    : "Google returned a different address from the mailbox you chose. Start again and choose that mailbox.");

/** The mailbox a sign-in was started for, while it is still connected. */
export async function boundMailbox(
  deps: ApiDeps, accountId: string, id: string,
): Promise<{ address: string; status: string } | null> {
  const [m] = await (deps.db as unknown as Tx).select({ address: mailboxes.address, status: mailboxes.status }).from(mailboxes)
    .where(and(eq(mailboxes.id, id), eq(mailboxes.accountId, accountId), ne(mailboxes.status, "disabled"))).limit(1);
  return m ?? null;
}

/** The mailbox a return may be stored in (`null`: any, a new connection's), or the refusal it is answered. */
export async function bindingOf(
  deps: ApiDeps, provider: Provider,
  session: { accountId: string; sessionId?: string | null },
  ceremony: { mailboxId: string | null; sessionId: string | null },
): Promise<{ address: string } | null> {
  if (ceremony.sessionId === null || ceremony.sessionId !== session.sessionId) throw sessionChanged(provider);
  if (ceremony.mailboxId === null) return null;
  const bound = await boundMailbox(deps, session.accountId, ceremony.mailboxId);
  if (bound === null) throw mailboxGone(provider);
  return bound;
}

export const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
