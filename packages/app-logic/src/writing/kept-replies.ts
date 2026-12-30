import { draftOverCeiling } from "@trafficflow/core/outbound-text";
import type { MirrorStore, OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { useEffect } from "react";
import type { StorageScope } from "../storage/scope.js";
import { alternateOf, closedComposers, composerId } from "./compose.js";
import {
  readReplyDraft,
  readReplyMeta,
  readReplyVersions,
  replyLanesOf,
  writeReplyMeta,
} from "./mail-send.js";
import type { LaneEnvelope, ReplyEditorMeta } from "./mail-send.js";
import { replyContentMarker, type ReplyDraftForm } from "./reply-autosave.js";
import { readReplyDraftWrite, withReplyDraftWrite } from "./reply-draft-write.js";
import { isRichEmpty, type RichValue } from "./rich-text.js";

/**
 * A REPLY A WINDOW KEPT AND NEVER SAVED. The editor writes every keystroke on this device and the account's row
 * after a pause. A window closed inside that pause leaves its words here with nothing that shows them: the letter
 * offers only Reply, and Drafts lists rows. Its notes name the window and the words they were written under, so
 * another window can tell them from the words of a window that is still open.
 */
export interface KeptReply {
  /** The answered letter's id, or `fwd:<id>` for a forward. */
  lane: string;
  parentId: string;
  mode: "reply" | "forward";
  body: RichValue;
  meta: ReplyEditorMeta & { by: { tab: string; words: string }; envelope: LaneEnvelope };
}

const FORWARD = "fwd:";

/** The lane's words while they are a reply no row was ever made for, under notes that belong to them. */
export function keptReplyOf(lane: string, scope: StorageScope): KeptReply | null {
  const forward = lane.startsWith(FORWARD);
  const parentId = forward ? lane.slice(FORWARD.length) : lane;
  // A lane whose remainder is still namespaced belongs to a surface with a row of its own.
  if (parentId === "" || parentId.includes(":")) return null;
  const { by, envelope, ...notes } = readReplyMeta(lane, scope);
  if (by === undefined || envelope === undefined || notes.row !== undefined) return null;
  const body = readReplyDraft(lane, scope);
  if (isRichEmpty(body) || by.words !== replyContentMarker(body)) return null;
  return { lane, parentId, mode: forward ? "forward" : "reply", body, meta: { ...notes, by, envelope } };
}

/** The kept replies this window may take up: its own from before it was last opened, and a closed window's. */
export async function takeableReplies(lanes: readonly string[], scope: StorageScope): Promise<KeptReply[]> {
  const kept = lanes.flatMap((lane) => keptReplyOf(lane, scope) ?? []);
  if (kept.length === 0) return [];
  const closed = await closedComposers(kept.map((k) => k.meta.by.tab));
  // Read again: the window may have saved or sent them while the browser was asked.
  return kept.filter(
    (k) => closed.has(k.meta.by.tab) && keptReplyOf(k.lane, scope)?.meta.by.words === k.meta.by.words,
  );
}

const alternateFor = ({ lane, mode }: KeptReply, scope: StorageScope) =>
  mode === "reply" ? alternateOf(readReplyVersions(lane, scope)) : undefined;

/**
 * ONE WINDOW TAKES THE WORDS UP. A browser that brings its windows back together starts each of them on the same
 * words. The first puts its own name beside them, under the lock that orders the writes of this lane: whoever comes
 * after finds that name, or the row the first one made of them. A row that has ended meanwhile held an earlier reply
 * of the same words; the server is asked for that (`fateOf`) before the lock, which a save of this lane may wait for.
 * Where the name cannot be kept, no window takes them.
 */
export async function claimKeptReply(
  kept: KeptReply,
  store: MirrorStore,
  scope: StorageScope,
  fateOf: (lane: string, row: string) => Promise<"held" | "gone" | "unknown">,
): Promise<boolean> {
  const { lane, body, meta } = kept;
  const holds = replyContentMarker(body, alternateFor(kept, scope));
  const madeOfThese = async (): Promise<string | null> => {
    const made = await readReplyDraftWrite(store, lane, scope);
    return made?.kind === "saved" && made.holds === holds ? made.id : null;
  };
  try {
    const earlier = await madeOfThese();
    if (earlier !== null && (await fateOf(lane, earlier)) !== "gone") return false;
    return await withReplyDraftWrite(lane, scope, async () => {
      if ((await madeOfThese()) !== earlier) return false;
      const now = keptReplyOf(lane, scope)?.meta.by;
      if (now?.tab !== meta.by.tab || now.words !== meta.by.words) return false;
      const by = { ...now, tab: composerId() };
      return now.tab === by.tab || writeReplyMeta(lane, { ...readReplyMeta(lane, scope), by }, scope);
    });
  } catch {
    return false;
  }
}

export const keptReplyLanes = (scope: StorageScope): string[] => replyLanesOf(scope, "body");

/** What the pause of the closed window would have saved. */
export function keptReplyForm(
  kept: KeptReply,
  parent: EngineMessage | null,
  scope: StorageScope,
): ReplyDraftForm {
  const { lane, parentId, mode, body, meta } = kept;
  const alternate = alternateFor(kept, scope);
  return {
    lane,
    ...(alternate && !draftOverCeiling(alternate.text, alternate.html) ? { replyAlternate: alternate } : {}),
    ...(mode === "forward" ? { forwardOf: parentId, forwardParts: meta.forwardParts ?? null } : {}),
    threadId: mode === "reply" ? (parent?.threadId ?? null) : null,
    mailboxId: meta.envelope.mailboxId,
    subject: meta.subject ?? meta.envelope.subject,
    subjectEdited: meta.subject !== undefined,
    body: body.text,
    html: body.html,
    to: meta.envelope.to,
    cc: meta.envelope.cc,
    bcc: meta.envelope.bcc,
    attachmentNames: meta.recovery?.missingAttachmentNames ?? [],
  };
}

/** After the first answer of the server: long enough for the other windows of a start to hold their locks. */
export const KEPT_REPLY_WAIT_MS = 3_000;

/** Once per engine, a moment after this device has read the account: what has a draft there is known by then. */
export function useAfterFirstSync(engine: OhmailEngine, run: () => Promise<void>): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      if (timer !== undefined || engine.drainsCompleted() === 0) return;
      timer = setTimeout(() => void run().catch(() => undefined), KEPT_REPLY_WAIT_MS);
    };
    look();
    const stop = engine.subscribe(look);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [engine, run]);
}
