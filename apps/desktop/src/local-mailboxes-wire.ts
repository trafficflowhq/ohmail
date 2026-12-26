import { mailboxRosterOver, NONE, type MailboxesWire } from "@ohmail/app/host";
import { refusalOf } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { desktopFilings } from "./local-filings.js";
import { checkMailboxHere } from "./local-self-check.js";
import type { ResyncReceipt } from "@ohmail/app-logic/mailboxes/pane-contract";
import { bridgeFetch, retryingBridgeFetch } from "./bridge-fetch.js";
import { readMailboxRowsVia } from "./mailbox-facts-wire.js";

/** The native bridge reads the complete roster and submits an explicit resync. */
export const desktopMailboxRequests = {
  list: (options: { counts: boolean }) => readMailboxRowsVia(retryingBridgeFetch, options),
  async resync(id: string): Promise<ResyncReceipt> {
    const response = await bridgeFetch(`/mailboxes/${encodeURIComponent(id)}/resync`, { method: "POST" });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
      throw { ...body?.error, status: response.status };
    }
    const receipt = await response.json().catch(() => null) as ResyncReceipt;
    return typeof receipt?.requestedAt === "string" ? { requestedAt: receipt.requestedAt } : null;
  },
  async answerSenderName(id: string, use: boolean): Promise<{ displayName?: string | null }> {
    const response = await bridgeFetch(`/mailboxes/${encodeURIComponent(id)}/sender-name`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ use }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
      throw { ...body?.error, status: response.status };
    }
    return await response.json() as { displayName?: string | null };
  },
};

export function desktopMailboxWire(local: boolean, out: MailboxesWire["out"]): MailboxesWire {
  return {
    ...mailboxRosterOver(desktopMailboxRequests, local, out),
    filings: desktopFilings,
    selfCheck: local ? async (id) => {
      try {
        return { ok: true, value: await checkMailboxHere(id) };
      } catch (failure) {
        return { ok: false, refusal: refusalOf(failure) };
      }
    } : NONE,
  };
}
