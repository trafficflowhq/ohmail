/**
 * THE WINDOW'S MAILBOX LIST — the bridge binding, and deliberately nothing else.
 *
 * The narrowing is `mailbox-facts-wire.ts`'s, shared with the served host client's bearer
 * transport; this file supplies only the window's transport, the RETRYING read, so one refused
 * frame down the pipe is not the whole answer. A module of its own because the pane that
 * renders the list is published at older commits' content — an import added there would name
 * a module those trees do not have.
 */

import type { MailboxProbe } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { retryingBridgeFetch } from "./bridge-fetch.js";
import { readMailboxFactsVia, readSearchMailboxTotalVia } from "./mailbox-facts-wire.js";

/**
 * The mailboxes this install opens, for the shared shell's sync line. `counts` rides through to
 * `?counts=1`: the shell asks for it only while a mailbox's first import is unstamped, because
 * that is the only sentence whose numerator the renderer's windowed mirror cannot supply.
 */
export const readMailboxFacts: MailboxProbe = (opts) =>
  opts?.pull
    ? readMailboxFactsVia(() => retryingBridgeFetch("/mailboxes?pull=1"), opts)
    : readMailboxFactsVia(retryingBridgeFetch, opts);

export function readSearchMailboxTotal(): Promise<number | null> {
  return readSearchMailboxTotalVia(retryingBridgeFetch);
}
