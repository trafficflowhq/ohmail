import type { AnswerOf, DraftProposalAnswer, DraftWrittenAnswer, ParamsOf, RequestOf } from "@ohmail/wire";
import type { RichValue } from "./rich-text.js";

/** One draft, in the shape the editor holds. */
export type DraftedReply = RichValue;

/** What `GET /drafts/:id` answers, in the members this flow reads. */
export interface DraftReplyRead {
  body?: string;
  html?: string | null;
  contentRevision?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * The calls a draft makes, gathered into something a host can hand in, the way
 * `SuggestWire` gathers the Screener's. What varies between the doors is only how the bytes
 * travel: the browser asks the API, the desktop its engine over the private pipe, a paired
 * browser the host computer over its bearer. When to spend, the press's key and what lands in the
 * editor stay here and cannot be forked.
 *
 * Named calls keep the routes inside the host transport.
 */
export type DraftPreview = (body: string) => void;
export type DraftPurchase = DraftWrittenAnswer | (DraftProposalAnswer & { park?: () => Promise<void> });

export interface DraftReplyWire {
  availability?: "checking" | "needsSetup";
  /** Is there anything to ask at all? False shows the unavailable notice and spends nothing. */
  configured: () => boolean;
  /**
   * `POST /messages/:id/draft`, the purchase. The key is the caller's, minted once per press and
   * reused on a retry of that press, so a lost answer is replayed instead of bought twice.
   */
  create: (
    messageId: ParamsOf<"POST /messages/:id/draft">["id"],
    idempotencyKey: string,
    onPreview?: DraftPreview,
    fullConversation?: boolean,
  ) => Promise<AnswerOf<"POST /messages/:id/draft">>;
  /** `GET /drafts/:id`, the draft that purchase wrote. A read; it spends nothing. */
  read: (draftId: string) => Promise<DraftReplyRead>;
  /** Take a stored proposal while its editor still owns the purchase. Otherwise leave it in Drafts. */
  takeStoredProposal?: (draftId: string, current: () => boolean) => Promise<DraftReplyRead | null>;
  /** Older servers may store the purchase. Remove it only at the revision the composer saved. */
  discardStoredProposal?: (draftId: string, revision: string) => Promise<unknown>;
  /** A phone waits for its native keeper before releasing the server copy or the purchase receipt. */
  confirmReplyWords?: (storageKey: string) => Promise<boolean>;
  /**
   * `POST /drafts/from-text`, a purchase made of the person's own words, under the caller's key as {@link create}.
   * `none`: this host has no door for it.
   */
  fromText:
    | ((
        body: RequestOf<"POST /drafts/from-text">,
        idempotencyKey: string,
        onPreview?: DraftPreview,
        owner?: string | null,
      ) => Promise<DraftPurchase>)
    | "none";
  /** `DELETE /drafts/:id`: the purchase's own row, let go once its words stand in a composer's draft. */
  discard?: (draftId: string) => Promise<unknown>;
  /**
   * The `draftReply` sentence for 503 `drafter_unconfigured` on a door where the person can fix
   * it: a desktop install's model is chosen in its own settings. Absent (the web, a desktop on an
   * account): the server's sentence, since only its operator can connect a drafter.
   */
  noModel?: "noModelHere" | "noModelHost";
}
