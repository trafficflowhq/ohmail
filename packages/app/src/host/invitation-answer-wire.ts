import type { InvitationAnswerBody, InvitationAnswerResult } from "@ohmail/wire";

/** One answer per press. The host supplies a transport that never replays a send. */
export function invitationAnswerVia(request: (url: string, init: RequestInit) => Promise<Response>) {
  return async (
    messageId: string,
    body: InvitationAnswerBody,
    key: string,
  ): Promise<InvitationAnswerResult> => {
    const res = await request(`/messages/${encodeURIComponent(messageId)}/invitation/answer`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    if (res.ok) return (await res.json()) as InvitationAnswerResult;
    const error = await res.json().then(
      (b: { error?: { code?: unknown; message?: unknown } }) => b?.error,
      () => undefined,
    );
    const said =
      typeof error?.message === "string" ? error.message : `the mail engine answered ${res.status}`;
    throw Object.assign(new Error(said), { status: res.status, code: error?.code });
  };
}
