import { isPendingOutboxSend, MUTATION_KINDS } from "../state/surface";
import {
  COMPOSE_DRAFT_PREFIX, COMPOSE_ROW_PREFIX, COMPOSE_SESSION_PREFIX,
  decodeComposeDraft, hasComposeRecoveryDetails, holdsSig, matchesReplyRevision, worthSaving,
} from "@ohmail/app-logic/writing/compose";
import {
  OWNED_REPLY_DRAFT_PREFIX, OWNED_REPLY_META_PREFIX, REPLY_DRAFT_PREFIX, REPLY_META_PREFIX, type ReplyEditorMeta,
} from "@ohmail/app-logic/writing/mail-send";
import { replyContentMatches } from "@ohmail/app-logic/writing/reply-autosave";
import { parseRichValue } from "@ohmail/app-logic/writing/rich-text";
import { SEND_LOCKS_PREFIX } from "@ohmail/app-logic/writing/send-lock";
import { mirrorOwnerKey } from "../net/pairing";
import { scopeNamedBy } from "./kept-families";
import { scopeOf } from "./scope";
import type { ShellNative } from "./shell-port";

export type PairingKeeper = Pick<ShellNative, "keeperKeptWords" | "keeperKeptRows">;

const mutationKinds: ReadonlySet<string> = new Set(MUTATION_KINDS);
const replyPrefixes = [
  [REPLY_DRAFT_PREFIX, REPLY_META_PREFIX], [OWNED_REPLY_DRAFT_PREFIX, OWNED_REPLY_META_PREFIX],
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown) => typeof value === "string";
const isStringList = (value: unknown) => Array.isArray(value) && value.every(isString);
const replyNoteFields = {
  subject: isString,
  sig: isRecord,
  row: (row: unknown) => isRecord(row) && isString(row.id) && isString(row.at) &&
    [row.holds, row.pending, row.rev].every((value) => value === undefined || isString(value)),
  envelope: isRecord,
  envelopeText: (value: unknown) => isRecord(value) && [value.to, value.cc, value.bcc].every(isString),
  by: isRecord,
  creates: isStringList,
  forwardParts: isStringList,
  forwardSources: Array.isArray,
  recipientText: isRecord,
  recovery: isRecord,
  plannedFor: isString,
  plannedTold: (value: unknown) => value === true,
  notSent: isRecord,
} satisfies Record<keyof ReplyEditorMeta, (value: unknown) => boolean>;

function isReplyNote(value: unknown): value is ReplyEditorMeta {
  return isRecord(value) && Object.entries(value).every(([key, field]) =>
    Object.hasOwn(replyNoteFields, key) && replyNoteFields[key as keyof ReplyEditorMeta](field));
}

/** Count the selected keeper's letters, including the interval between pressing Send and the queue taking it.
 * Only the count crosses to the Servers page. A draft, its save and its send can all name the same letter. */
export async function pairedDrafts(
  keeper: PairingKeeper | null, origin: string, accountId: string, digest: (text: string) => Promise<string>,
): Promise<number | null> {
  const deadline = Date.now() + 2_000;
  if (!keeper) return null;
  try {
    const scope = await scopeOf(mirrorOwnerKey(origin, accountId), digest);
    if (Date.now() >= deadline) return null;
    const read = await keeper.keeperKeptWords(scope);
    if (!Array.isArray(read) || read.some((pair) => !Array.isArray(pair) || pair.length !== 2 || pair.some((v) => typeof v !== "string"))) return null;
    const words = new Map(read.filter(([key]) => (scopeNamedBy(key) ?? scope) === scope));
    const letters = new Set<string>();
    const presses = new Map<string, string>();
    const locks = JSON.parse(words.get(SEND_LOCKS_PREFIX + scope) ?? "[]");
    if (!Array.isArray(locks)) return null;
    for (const lock of locks) {
      if (typeof lock.key !== "string") return null;
      const press = lock.beforeOutbox;
      if (!press) continue;
      const id = lock.draftId ?? press.mutation?.draftCreateKey ?? press.createKey ?? lock.key;
      presses.set(lock.session ?? lock.lane, id);
      letters.add(id);
    }
    for (const [key, raw] of words) {
      if (Date.now() >= deadline) return null;
      if (key.startsWith(COMPOSE_DRAFT_PREFIX)) {
        const suffix = key.slice(COMPOSE_DRAFT_PREFIX.length);
        const [session, row, buffer] = key.includes(":handoff:") ? JSON.parse(raw) : [
          words.get(COMPOSE_SESSION_PREFIX + suffix), words.get(COMPOSE_ROW_PREFIX + suffix), raw,
        ];
        if (buffer === null && key.includes(":handoff:")) continue;
        if (typeof buffer !== "string") return null;
        const fields = decodeComposeDraft(buffer);
        const saved = JSON.parse(buffer);
        const { holds, creates } = saved;
        if (!["to", "cc", "bcc", "body", "subject"].some((k) => typeof saved[k] === "string") ||
            ["to", "cc", "bcc", "body", "subject", "html"].some((k) => k in saved && typeof saved[k] !== "string")) return null;
        if (holds?.row && !holds.pending && !holds.gone && holds.sig === holdsSig(fields) &&
            !hasComposeRecoveryDetails(fields) && (holds.fromMailboxId === undefined || holds.fromMailboxId === fields.fromMailboxId)) continue;
        if (worthSaving(fields)) letters.add(presses.get(session) ?? row ?? holds?.row ?? creates?.at(-1) ?? session ?? key);
      } else {
        const prefixes = replyPrefixes.find(([body, meta]) => key.startsWith(body) || key.startsWith(meta));
        if (!prefixes) continue;
        const [bodyPrefix, metaPrefix] = prefixes;
        const suffix = key.slice(key.startsWith(bodyPrefix) ? bodyPrefix.length : metaPrefix.length);
        const bodyKey = bodyPrefix + suffix;
        if (bodyKey !== key && words.has(bodyKey)) continue;
        const body = words.get(bodyKey);
        const meta: unknown = JSON.parse(words.get(metaPrefix + suffix) ?? "{}");
        if (!isReplyNote(meta)) return null;
        const parent = bodyKey.slice(bodyKey.indexOf(":") + 1);
        const rich = parseRichValue(body);
        if (meta.row && !meta.row.pending && !meta.recipientText && !meta.recovery &&
            (!body || replyContentMatches(meta.row.holds, rich)) &&
            (meta.envelope
              ? matchesReplyRevision(meta.envelope, parent, rich, meta.row.rev, meta.envelopeText, meta.forwardParts)
              : !meta.envelopeText)) continue;
        if (body || meta.subject || meta.recipientText || meta.recovery || meta.envelope || meta.envelopeText || meta.row?.pending)
          letters.add(presses.get(parent) ?? meta.row?.id ?? meta.creates?.at(-1) ?? bodyKey);
      }
    }
    // Read one portion at a time. A single queued letter can carry all its files.
    let type = "", id = "";
    const seen = new Set<string>();
    while (Date.now() < deadline) {
      const rows = await keeper.keeperKeptRows(scope, type, id);
      if (!Array.isArray(rows) || Date.now() >= deadline) return null;
      if (!rows.length) return letters.size;
      for (const row of rows) {
        if (Date.now() >= deadline) return null;
        ({ type, id } = row);
        const key = type + ":" + id;
        if (typeof id !== "string" || !id || seen.has(key)) return null;
        seen.add(key);
        const record = JSON.parse(row.json);
        const entry = record.entity;
        if (record.id !== id || record.type !== type || record.seq !== 0 || !entry) return null;
        if (type === "routing_journal" && typeof entry.value === "string") continue;
        if (type === "compose_letter" && entry.v === 1 && entry.id === id && typeof entry.body === "string") letters.add(id);
        else if (type === "compose_file" && typeof entry.letterId === "string" && typeof entry.contentBase64 === "string")
          letters.add(entry.letterId);
        else if (type === "compose_file" && id.startsWith("refused:") && Array.isArray(entry.attachments) && entry.attachments.length &&
                 entry.attachments.every((file: { contentBase64?: unknown }) => typeof file.contentBase64 === "string"))
          letters.add(id.slice("refused:".length));
        else if (type === "outbox_entry" || type === "outbox_abandoned") {
          const m = entry.mutation;
          if (![1, 2, 3].includes(entry.v) || entry.id !== id || typeof entry.key !== "string" ||
              !entry.key || !Number.isFinite(entry.at) || !Number.isInteger(entry.n)) return null;
          if (!isRecord(m) || typeof m.kind !== "string" || !mutationKinds.has(m.kind)) return null;
          if (m.kind === "mark_seen" && (typeof m.unread !== "boolean" || !isStringList(m.messageIds))) return null;
          if (m.kind !== "draft_save" && m.kind !== "mail_send") continue;
          const target = m.kind === "mail_send" ? m.inReplyTo : m.draftId;
          if (typeof m.body !== "string" || (target !== null && typeof target !== "string")) return null;
          if (["confirmed", "superseded", "withdrawn", "withdrawOwed"].some((k) => k in entry && typeof entry[k] !== "boolean")) return null;
          if (entry.confirmed === true || entry.superseded === true || (entry.withdrawn === true && !entry.withdrawOwed)) continue;
          if (isPendingOutboxSend(entry) || m.kind === "draft_save") {
            const letter = m.draftId ?? m.draftCreateKey ?? entry.letterKey ?? entry.key;
            if (typeof letter !== "string") return null;
            letters.add(letter);
          }
        } else return null;
      }
    }
    return null;
  } catch {
    return null;
  }
}
