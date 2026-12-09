/**
 * THE WEB'S DRAFT WIRE: drafting calls over the server client. It is the web host's own answer
 * to the host contract's `draftReply` (`web-supplies.tsx` hands it); the drafted reply's hook names no server client.
 * Moved out of the drafted reply's hook (`draft-reply.ts`, in app-logic's writing folder since) as it stood.
 */
import { api, apiConfigured, boundApiFamily } from "../../api-client";
import type { AnswerOf } from "@ohmail/wire";
import type { DraftReplyRead, DraftReplyWire } from "@ohmail/app-logic/writing/draft-reply";

/**
 * The hosted transport, and the default, so the web is unchanged. Each member reaches `api` only
 * when called: a module that merely imports this one (every test that mocks `api-client` without
 * `api`) touches nothing at load, as before the wire existed.
 */
export const CLOUD_WIRE: DraftReplyWire = {
  configured: () => apiConfigured(),
  create: (id, idempotencyKey, onDraftPreview, fullConversation) => api<AnswerOf<"POST /messages/:id/draft">>(`/messages/${id}/draft`, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    onDraftPreview,
    body: { proposalOnly: true, ...(fullConversation ? { fullConversation: true } : {}) },
  }),
  read: (draftId) => api<DraftReplyRead>(`/drafts/${draftId}`),
  fromText: async (body, idempotencyKey, onDraftPreview, owner = null) => {
    const family = owner === null ? null : boundApiFamily(owner);
    const result = await api<AnswerOf<"POST /drafts/from-text">>("/drafts/from-text", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      onDraftPreview,
      body: { ...body, proposalOnly: true },
      ...(owner === null ? {} : { expectedOwner: owner }),
      ...(family === null ? {} : { expectedFamily: family }),
    });
    if ("draftId" in result) return result;
    return {
      ...result,
      park: async () => {
        const { body: text, html, ...draft } = result.proposal;
        await api<AnswerOf<"POST /drafts">>("/drafts", {
          method: "POST",
          expectedOwner: owner,
          ...(family === null ? {} : { expectedFamily: family }),
          headers: { "Idempotency-Key": `${idempotencyKey}-park` },
          body: { ...draft, ...(html ? { html } : { body: text }) },
        });
      },
    };
  },
  discard: (draftId) => api(`/drafts/${draftId}`, { method: "DELETE" }),
};

const CHECKING: DraftReplyWire = { ...CLOUD_WIRE, availability: "checking", configured: () => false };
const NEEDS_SETUP: DraftReplyWire = { ...CLOUD_WIRE, availability: "needsSetup", configured: () => false };

export function webDraftReplyWire(selfHost: boolean, ai: boolean | null | undefined): DraftReplyWire {
  if (!selfHost || ai === true) return CLOUD_WIRE;
  return ai === false ? NEEDS_SETUP : CHECKING;
}
