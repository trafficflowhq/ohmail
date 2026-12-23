/** What a draft's row says of it, from its fields alone. */
import type { EngineDraft } from "@ohmail/wire";
import { useMemo } from "react";
import type { DiscardRefusalWhy, DiscardWords } from "@ohmail/app-logic/drafts";
import { standDownReasonKeys } from "@ohmail/app-logic/drafts/stand-down";
import { useText, type Text } from "../text/index.js";

/** Everybody it is for, by name where it has one, or nothing. */
export function recipientsOf(d: Pick<EngineDraft, "to" | "cc" | "bcc">): string {
  return [...d.to, ...d.cc, ...d.bcc].map((a) => a.name || a.address).join(", ");
}

/** Why a scheduled letter did not go, in the row and over the letter. */
export function notSentNote(t: Text, reason: string): string {
  const key = standDownReasonKeys.get(reason);
  return t("scheduleFailedNote", { reason: key && t.has(key) ? t(key) : reason });
}

export interface VersionDetails {
  excerpt?: string;
  files?: readonly string[];
}

const plainWords = (body: string | null | undefined): string => (body ?? "").replace(/\s+/g, " ").trim();

function commonPrefix(left: string, right: string): number {
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
  return i;
}

function differenceNear(body: string, split: number): string | undefined {
  if (split === 0) return;
  const start = Math.max(split - 14, body.lastIndexOf(" ", split - 1) + 1);
  return body.slice(start, split + 48).trim() || undefined;
}

/** Near-identical versions show differing words and, when the words match, their listed files. */
export function draftVersionDetails(drafts: readonly EngineDraft[]): Map<string, VersionDetails> {
  const groups = new Map<string, EngineDraft[]>();
  for (const draft of drafts) {
    if (draft.status !== "draft") continue;
    const key = JSON.stringify([draft.mailboxId, draft.subject.trim(), recipientsOf(draft)]);
    const group = groups.get(key);
    if (group) group.push(draft);
    else groups.set(key, [draft]);
  }
  const details = new Map<string, VersionDetails>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const versions = new Map<string, EngineDraft[]>();
    for (const draft of group) {
      const body = plainWords(draft.body);
      const matching = versions.get(body);
      if (matching) matching.push(draft);
      else versions.set(body, [draft]);
    }
    const words = [...versions.keys()].sort();
    for (const [i, body] of words.entries()) {
      const split = Math.max(commonPrefix(body, words[i - 1] ?? ""), commonPrefix(body, words[i + 1] ?? ""));
      const excerpt = differenceNear(body, split);
      const matching = versions.get(body)!;
      const files = differentFiles(matching);
      for (const [at, draft] of matching.entries()) {
        if (excerpt || files) details.set(draft.id, { excerpt, files: files?.[at] });
      }
    }
  }
  return details;
}

function differentFiles(drafts: readonly EngineDraft[]): string[][] | undefined {
  if (drafts.length < 2) return;
  const files = drafts.map((draft) => [
    ...(draft.attachmentNames ?? []),
    ...(draft.forwardSources?.map((file) => file.filename) ?? []),
  ]);
  const first = JSON.stringify(files[0]);
  return files.some((names) => JSON.stringify(names) !== first) ? files : undefined;
}

export function refusalKey(why: DiscardRefusalWhy): string {
  return why === "still-sending"
    ? "discardStillSending"
    : why === "cancel-unknown"
      ? "discardCancelUnknown"
      : "discardUnknownJar";
}

/** What Discard's window says, in Drafts' own words: the seat hands these to `useDraftsList`. */
export function discardWordsOf(t: Text): DiscardWords {
  return {
    discarded: t("reportDiscarded"),
    pending: t("discardPending"),
    settled: t("discardSettled"),
    undo: t("reportUndo"),
    changed: t("discardChanged"),
    unsupported: t("discardUnsupported"),
    notSent: t("discardedNotSent"),
    refused: (reason) => (reason === null ? t("discardRefusedUnnamed") : t("discardRefused", { reason })),
    queued: (wait) => (wait === "organizer" ? t("discardAwaitingOrganizer") : t("discardQueued")),
  };
}

/** {@link discardWordsOf} for the place's own namespace. */
export function useDiscardWords(): DiscardWords {
  const t = useText("drafts");
  return useMemo(() => discardWordsOf(t), [t]);
}
