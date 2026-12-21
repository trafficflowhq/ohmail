/**
 * YES, MAYBE OR NO FROM THIS WINDOW. The published bundle aliases the Cloud client to a refusing stub, so the
 * reader's invitation answers over the bridge: `POST /messages/:id/invitation/answer` is served by the engine on this
 * computer on the standalone door and relayed to the account on a hosted one, as every other write of this window.
 *
 * One request per press, never asked again here and never kept for a later try: the press's key is the send's, and
 * the server answers a repeated press of the same answer from the letter's one answer draft, so nothing leaves twice.
 * A refusal rejects with the status and the server's code, and the card says it could not confirm the reply.
 */
import type { InvitationAnswerBody, InvitationAnswerResult } from "@ohmail/wire";
import { bridgeFetch } from "./bridge-fetch.js";

export async function invitationAnswerOverBridge(
  messageId: string,
  body: InvitationAnswerBody,
  key: string,
): Promise<InvitationAnswerResult> {
  const res = await bridgeFetch(`/messages/${encodeURIComponent(messageId)}/invitation/answer`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  if (res.ok) return (await res.json()) as InvitationAnswerResult;
  const error = await res.json().then(
    (b: { error?: { code?: unknown; message?: unknown } }) => b?.error,
    () => undefined,
  );
  const said = typeof error?.message === "string" ? error.message : `the mail engine answered ${res.status}`;
  throw Object.assign(new Error(said), { status: res.status, code: error?.code });
}
