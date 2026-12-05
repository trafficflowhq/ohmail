import { Parser } from "htmlparser2";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";
import { mailboxes, messages } from "./schema-mail.js";

const SOURCE = "data-quoted-source";
const BLOCK = /^(?:p|br|h[1-3]|hr|ul|ol|li|blockquote|pre)$/;

export interface ErasedQuoteSource {
  id: string;
  sender: string;
  text: string;
}

export function draftQuoteSources(html: string | null | undefined): string[] {
  return html ? [...html.matchAll(/<span data-quoted-source="([\w-]{1,64})">/g)].map((match) => match[1]!) : [];
}

/** A draft may arrive from another device after the source mailbox was erased. */
export async function unavailableDraftQuoteSources(
  tx: Tx, accountId: string, html: ReadonlyArray<string | null | undefined>,
): Promise<ErasedQuoteSource[]> {
  const ids = [...new Set(html.flatMap(draftQuoteSources))]
    .filter((id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  if (ids.length === 0) return [];
  const live = await dialect(tx).forUpdate(tx.select({ id: messages.id }).from(messages)
    .innerJoin(mailboxes, and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, messages.mailboxId)))
    .where(and(eq(messages.accountId, accountId), inArray(messages.id, ids), isNull(mailboxes.erasedAt)))
    .orderBy(mailboxes.id, messages.id), { mode: "key share" });
  const kept = new Set(live.map(({ id }) => id));
  return ids.filter((id) => !kept.has(id)).map((id) => ({ id, sender: "", text: "" }));
}

/** Quoted history is stored as plain words in blockquotes, with edits mixed into those words. */
export function withoutErasedDraftHistory(
  body: { text: string; html: string | null }, sources: readonly ErasedQuoteSource[],
): { text: string; html: string | null } {
  const html = body.html;
  if (!html || sources.length === 0) return body;
  const tracked = draftQuoteSources(html);
  if (tracked.length > 0) {
    const erased = new Set(sources.map(({ id }) => id));
    const remaining = removeTrackedSources(html, erased);
    if (remaining === html) return body;
    return bodyFromHtml(draftQuoteSources(remaining).length === 0
      ? remaining.replaceAll('<blockquote data-quoted-history="edited">', "<blockquote>") : remaining);
  }
  return body;
}

function removeTrackedSources(html: string, erased: ReadonlySet<string>): string {
  let result = "";
  let at = 0;
  let depth = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name !== "span") return;
      if (depth === 0 && erased.has(attrs[SOURCE] ?? "")) {
        result += html.slice(at, parser.startIndex);
        depth = 1;
      } else if (depth > 0) depth += 1;
    },
    onclosetag(name) {
      if (name === "span" && depth > 0 && --depth === 0) at = parser.endIndex + 1;
    },
  });
  parser.end(html);
  return result + html.slice(at);
}

function bodyFromHtml(html: string): { text: string; html: string | null } {
  let plain = "";
  const addBreak = (name: string) => { if (BLOCK.test(name) && !plain.endsWith("\n")) plain += "\n"; };
  new Parser({ onopentag: addBreak, onclosetag: addBreak, ontext: (text) => { plain += text; } }).end(html);
  return { text: plain.trim(), html: html || null };
}
