"use client";

/**
 * Buying a drafted reply — the control that names the cost before it spends, and hands the answer to the editor
 * rather than the wire. Two non-negotiable invariants: NOTHING SENDS — AI proposes and the user decides; the text
 * lands in the reply editor and stops there — no `mail_send`, no triage change, and no discharge of the Reply Run's
 * debt (that is `onSendSettled`'s, keyed on a SEND settling). And THE COST IS STATED BEFORE IT IS TAKEN — one draft
 * is 15 credits ({@link DRAFT_REPLY_COST_CREDITS}), the figure the route charges, not one computed from a balance.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { repairLegacyDraftHtml } from "@trafficflow/core/outbound-text";
import { keepDeletedQuote, type RichValue } from "./rich-text.js";
import type { MirrorStore } from "@ohmail/client-engine";
import {
  buyRecordedReply, purchaseVersions, readPaidReply, replyPurchaseJournal, settlePaidReply, useReplayReplyPurchase, type ReplyPurchase,
} from "./draft-reply-purchase.js";
import type { DraftedReply, DraftPreview, DraftPurchase, DraftReplyRead, DraftReplyWire } from "./draft-reply-wire.js";
import type { Translator } from "../text/translator.js";
import { aiRefusalKey, draftFailureKey } from "../text/ai-refusal-copy.js";
import type { DraftReplyControl, DraftReplyPhase, DraftVersions, OwnText } from "./draft-reply-control.js";

export type { DraftReplyControl, DraftReplyPhase, OwnText } from "./draft-reply-control.js";
export type { DraftedReply, DraftReplyRead, DraftReplyWire } from "./draft-reply-wire.js";

/**
 * What one draft costs: 15 credits. The plan is sold in CREDITS and an action has its own price
 * (a draft 15 against a classification's 1, on the metering service's card). A literal, not an
 * import: the webapp takes no dependency on `@trafficflow/db` (`connect-gate-order.test.ts`
 * asserts it), and `test/landing-pricing-matches-plan-card.test.ts` holds this literal to the
 * metering service's own card. `DraftingService` still spends once per request.
 */
export const DRAFT_REPLY_COST_CREDITS = 15;

/** The new letter's place among the letters a draft is bought for: no message's id has this shape. */
export const NEW_LETTER = "letter:new";

export function useDraftReply(opts: {
  /**
   * Where the answer goes. Called with the drafted reply and the message it answers; the CALLER decides whether it
   * replaces or is appended to whatever is already typed, because only the caller can see the editor. `letter`: a new
   * letter's draft, under the id its press named. `true`: the words stand in its composer, whose draft keeps them.
   */
  onDraft: (draft: DraftedReply, messageId: string, of: "reply" | "letter", versions: DraftVersions | undefined) => boolean | void;
  /** The host's draft transport. A host that answers `none` exposes no control. */
  wire: DraftReplyWire | "none";
  /** The mounted composer’s account, for a proposal saved after leaving that letter. */
  owner?: string | null;
  workingBody?: (messageId: string, of: "reply" | "letter") => RichValue;
  canTakeStoredProposal?: (messageId: string) => boolean;
  recovery?: {
    store: MirrorStore;
    activeReply: string | null;
    rowOf: (messageId: string) => string | null;
    isActive: (messageId: string) => boolean;
  };
  /** The whole catalogue's reader, as the host's text package answers it: the `draftReply` and `aiRefusal` sentences. */
  t: Translator;
}): DraftReplyControl | null {
  const { onDraft, owner, wire, t, workingBody, canTakeStoredProposal, recovery } = opts;
  const { store, activeReply, rowOf, isActive } = recovery ?? {};

  const [phase, setPhase] = useState<DraftReplyPhase>("closed");
  const [messageId, setMessageId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string>();
  const [notice, setNotice] = useState<string | null>(null);
  const triedRecovery = useRef<string | undefined>(undefined);
  const [own, setOwn] = useState<ReadonlyMap<string, OwnText>>(() => new Map());

  /**
   * The press counter, and the key of the press in flight.
   *
   * `run` discards an answer that arrives after the user has moved on — the same guard
   * `screener-suggest.ts` keeps for its dry runs. `key` is minted ONCE per press and reused if
   * that press has to be retried at the transport level, which is what makes a lost response
   * replay instead of buying a second draft; a second deliberate press is a different purchase
   * and gets a different key. `flight` is the letter of the purchase out; `letGo`: that reply was sent or discarded
   * since the press, so its answer cannot open a reply; `away`: its new letter left the composer, so it fills none.
   */
  const io = useRef<{
    run: number; key: string | null; of: string | null; busy: boolean; flight: string | null; letGo: boolean; away: boolean;
  }>({ run: 0, key: null, of: null, busy: false, flight: null, letGo: false, away: false });
  useEffect(() => {
    const current = io.current;
    return () => { current.run += 1; };
  }, []);

  /* Neither `open` nor `cancel` clears `busy`: only the answer of the request in flight does (a purchase is out). */
  const open = useCallback((id: string) => {
    if (wire === "none" || wire.availability !== undefined) return;
    io.current.run += 1;
    io.current.key = null;
    setPreview(undefined);
    setMessageId(id);
    setNotice(null);
    setPhase("offered");
  }, [wire]);

  const cancel = useCallback(() => {
    io.current.run += 1;
    io.current.key = null;
    setPreview(undefined);
    setPhase("closed");
    setNotice(null);
  }, []);

  /**
   * `of` names the purchase the kept key belongs to: the same purchase pressed again after a failure reuses it, any
   * other is a new one. `busy` holds a press while one runs, read before React has drawn the first: two presses in one
   * moment send one request.
   */
  const spend = useCallback((
    id: string, of: string, buy: (key: string, onPreview: DraftPreview) => Promise<DraftPurchase>, typed: RichValue | null,
    lands: "reply" | "letter", replyPurchase?: ReplyPurchase, retryKey?: string,
  ) => {
    if (wire === "none" || io.current.busy) return false;
    if (!wire.configured()) {
      // No route is available. Saying so beats a spinner that never resolves.
      setNotice(t("draftReply.unavailable"));
      return false;
    }
    if (io.current.of !== of) io.current.key = null;
    io.current.of = of;
    const startedBody = workingBody?.(id, lands);
    const run = ++io.current.run;
    io.current.key = retryKey ?? io.current.key ?? newKey();
    let key = io.current.key;
    const row = rowOf?.(id) ?? null;
    const startedInReply = isActive?.(id) === true;
    const editorStillOwns = () => (!startedInReply || isActive?.(id) === true)
      && (row === null || row === rowOf?.(id));
    const journal = replyPurchase && store && wire.discardStoredProposal
      ? replyPurchaseJournal(store, owner ?? null, id, row)
      : null;
    let replayed = false;
    triedRecovery.current = key;
    io.current.busy = true;
    io.current.flight = id;
    io.current.letGo = false;
    io.current.away = false;
    setPreview(undefined);
    setPhase("running");
    setNotice(t("draftReply.running"));

    void (async () => {
      // Only a purchase receipt naming a stored draft can justify saying it was written
      // when the subsequent read fails.
      let bought = false;
      try {
        const preview = (text: string) => {
          if (io.current.run === run && !io.current.letGo && !io.current.away) setPreview(text);
        };
        let purchase: DraftPurchase;
        if (journal && replyPurchase) {
          const receipt = await journal.begin(replyPurchase, key);
          replayed = retryKey !== undefined || receipt.key !== key;
          key = receipt.key;
          triedRecovery.current = key;
          if (io.current.run !== run || io.current.letGo) return;
          io.current.key = key;
          purchase = await buyRecordedReply(wire, id, receipt, preview, owner);
        } else {
          purchase = await buy(key, preview);
        }
        bought = "draftId" in purchase;
        let draft: DraftReplyRead | null;
        if ("proposal" in purchase) draft = purchase.proposal;
        else if (!journal && wire.takeStoredProposal) {
          const current = () => io.current.run === run && !io.current.letGo && !io.current.away
            && (canTakeStoredProposal?.(id) ?? true);
          draft = current() ? await wire.takeStoredProposal(purchase.draftId, current) : null;
        } else if (!journal) draft = await wire.read(purchase.draftId);
        else if (!editorStillOwns() || purchase.draftId === rowOf?.(id)) draft = null;
        else draft = await readPaidReply(wire, purchase.draftId, () => journal.clear(key), editorStillOwns);
        const letGo = io.current.letGo;
        const away = io.current.away;
        // An explicit departure can still park the purchased words. A reload has no live composer to park them.
        if (lands === "letter" && away && io.current.run === run && "proposal" in purchase) await purchase.park?.();
        if (io.current.run !== run) return;
        setPreview(undefined);
        io.current.key = null;
        setPhase("closed");
        // A parked proposal or an older server's saved draft is available in Drafts.
        if (lands === "letter" && (away || (letGo && bought))) {
          setNotice(t("draftReply.letterLeft"));
          return;
        }
        setNotice(null);
        if (letGo || draft === null || (journal && !editorStillOwns())) return;
        const text = draft.body ?? "";
        const current = workingBody?.(id, lands);
        const landed: DraftedReply = {
          ...keepDeletedQuote(current, { text, html: repairLegacyDraftHtml(draft.html ?? "", text) }),
          ...(lands === "letter" ? { aiDraft: true } : {}),
        };
        const versions = purchaseVersions({ id, owner: owner ?? null, current, startedBody, landed, typed, replayed });
        if (lands === "reply") {
          setOwn((all) => versions === undefined ? without(all, id) : withEntry(all, { ...versions, messageId: id }));
        }
        const kept = onDraft(landed, id, lands, versions) === true;
        if (journal) {
          if (kept) await settlePaidReply(wire, purchase, draft, id, owner ?? null, () => journal.clear(key));
        } else if (kept && "draftId" in purchase && !wire.takeStoredProposal) {
          void wire.discard?.(purchase.draftId).catch(() => undefined);
        }
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        if (!bought && status !== undefined && status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) {
          await journal?.clear(key).catch(() => undefined);
        }
        io.current.busy = false;
        if (io.current.run !== run) return;
        setPreview(undefined);
        if (io.current.letGo) {
          setPhase("closed");
          setNotice(null);
          return;
        }
        setPhase("offered");
        const paid = draftFailureKey(err);
        // The server settled this key. A deliberate new press can buy a fresh attempt.
        // An opaque failure keeps the key so a lost response can still be recovered.
        if (paid === "creditsUsed") io.current.key = null;
        setNotice(purchaseFailureNotice(err, t, bought, paid, wire.noModel));
      } finally {
        io.current.busy = false;
      }
    })();
    return true;
  }, [canTakeStoredProposal, isActive, onDraft, owner, rowOf, store, t, wire, workingBody]);

  const confirm = useCallback(() => {
    if (wire === "none" || !messageId || phase === "running") return;
    spend(messageId, messageId, (key, progress) => wire.create(messageId, key, progress), null, "reply", { fullConversation: false });
  }, [messageId, phase, spend, wire]);

  const press = useCallback((id: string, typed: RichValue, fullConversation = false, retryKey?: string) => {
    if (wire === "none" || phase === "running" || io.current.busy) return false;
    setMessageId(id);
    return spend(id, fullConversation ? `${id}\nfull` : id, (key, progress) => fullConversation
      ? wire.create(id, key, progress, true) : wire.create(id, key, progress), typed, "reply", { fullConversation }, retryKey);
  }, [phase, spend, wire]);

  /* The door for a draft made of the person's own words: the host's, or `none` (also where the host has no drafter). */
  const textWire = wire === "none" ? "none" : wire.fromText;
  const pressText = useCallback((id: string, text: string, typed: RichValue, fullConversation = false, retryKey?: string) => {
    if (textWire === "none" || io.current.busy) return false;
    setMessageId(id);
    // A server takes the quote of an older app out below a line "name · time". A line like it here is the person's.
    const alone = text.includes(" · ") ? { ownWordsOnly: true } : {};
    const body = { text, inReplyToMessageId: id, proposalOnly: true, ...(fullConversation ? { fullConversation: true } : {}), ...alone };
    return spend(id, JSON.stringify(body), (key, progress) => textWire(body, key, progress), typed, "reply", { words: body }, retryKey);
  }, [spend, textWire]);

  const pressLetter = useCallback((
    words: { text: string; mailboxId: string | null; subject: string }, typed: RichValue,
  ) => {
    const id = NEW_LETTER;
    if (textWire === "none" || io.current.busy) return false;
    setMessageId(id);
    const body = {
      text: words.text,
      ...(words.mailboxId !== null ? { mailboxId: words.mailboxId } : {}),
      ...(words.subject.trim() !== "" ? { subject: words.subject } : {}),
      proposalOnly: true,
    };
    return spend(id, `${id}\n${words.mailboxId ?? ""}\n${words.subject}\n${words.text}`,
      (key, progress) => textWire(body, key, progress, owner), typed, "letter");
  }, [owner, spend, textWire]);

  useReplayReplyPurchase({
    activeReply, store, owner, wire, phase, rowOf, isActive, io, triedRecovery, workingBody, press, pressText,
  });

  const keep = useCallback((o: OwnText) => setOwn((all) => withEntry(all, o)), []);
  const forget = useCallback((id: string) => {
    if (io.current.busy && io.current.flight === id) {
      io.current.letGo = true;
      setPreview(undefined);
    }
    setOwn((all) => without(all, id));
  }, []);
  const moved = useCallback((id: string) => {
    if (io.current.busy && io.current.flight === id) {
      io.current.letGo = true;
      io.current.away = true;
      setPreview(undefined);
    }
    setOwn((all) => without(all, id));
  }, []);
  const restore = useCallback((id: string) => {
    if (io.current.busy && io.current.flight === id) {
      io.current.letGo = false;
      io.current.away = false;
    }
  }, []);

  /* No drafter on this host: no control. Said after the hooks, which a mounted hook may not skip. */
  if (wire === "none") return null;
  return {
    offered: wire.availability === undefined,
    phase,
    preview,
    messageId,
    cost: DRAFT_REPLY_COST_CREDITS,
    notice,
    open,
    cancel,
    confirm,
    press,
    fromText: textWire !== "none" ? pressText : "none",
    letter: textWire !== "none" ? pressLetter : "none",
    letterId: NEW_LETTER,
    own,
    keep,
    forget,
    moved,
    restore,
  };
}

/**
 * The test is the `code`, not the status. The obvious rule — `status >= 500` — is wrong, and
 * `draft-reply.test.tsx` said so within a minute: "this deployment has no AI drafter connected"
 * is a 503 and one of the most useful sentences on the path. `errorResponse("internal", …)` is
 * the API's envelope for a throw nobody modelled — the only case where the message is machine
 * noise — and every deliberate refusal carries a code of its own. An empty message is caught
 * too: a blank notice is the same failure with fewer characters. `status === 0` is the
 * transport's own "we never reached ohmail", already a true sentence from `api-client`, and is
 * left alone.
 */
export function messageFor(err: unknown, fallback: string, opaque: string): string {
  if (!isRefusal(err)) return fallback;
  return err.code === "internal" || err.message.trim() === "" ? opaque : err.message;
}

/**
 * A refusal that came off a wire with its envelope: the browser's `ApiError`, or a host
 * transport's own class (the desktop's `DraftReplyRefused`) carrying the same status, code and
 * sentence. Read by shape alone, as `ai-refusal-copy.ts` reads `code`, so that this file names no
 * transport's class; a bare `Error` (a transport that never reached a server) has no status and
 * keeps the fallback. So does a host refusal with an
 * empty code: its body was no envelope (an HTML 502 from a relay), and its message is only the
 * transport's English "answered 502".
 */
function isRefusal(err: unknown): err is Error & { status: number; code: string } {
  const e = err as { status?: unknown; code?: unknown } | null;
  return err instanceof Error && typeof e?.status === "number" && typeof e.code === "string" && e.code !== "";
}

function purchaseFailureNotice(
  err: unknown, t: Translator, bought: boolean, paid: ReturnType<typeof draftFailureKey>, model: DraftReplyWire["noModel"],
): string {
  if (paid !== null) return t(`draftReply.${paid}`);
  if (model !== undefined && (err as { code?: unknown } | null)?.code === "drafter_unconfigured") {
    return model === "noModelHere" ? t("draftReply.noModelHere") : t("draftReply.noModelHost");
  }
  const refusal = aiRefusalKey(err);
  return refusal === null
    ? messageFor(err, t("draftReply.failed"), bought ? t("draftReply.failedOpaque") : t("draftReply.failedOpaqueEarly"))
    : t(`aiRefusal.${refusal}`);
}

/** The kept texts with `o` for its letter; no other letter's entry changes. */
function withEntry(all: ReadonlyMap<string, OwnText>, o: OwnText): ReadonlyMap<string, OwnText> {
  return new Map(all).set(o.messageId, o);
}

/** The kept texts without `id`'s; the same map when it held none. */
function without(all: ReadonlyMap<string, OwnText>, id: string): ReadonlyMap<string, OwnText> {
  if (!all.has(id)) return all;
  const next = new Map(all);
  next.delete(id);
  return next;
}

/** A fresh idempotency key — see `screener-suggest.ts` for why the fallback exists. */
function newKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return `dr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
