import type { EmailAddress, MessageDTO } from "@ohmail/wire";
import { normalizeMessageId, peopleOfHeader } from "@trafficflow/core/mail";

/** The stored lines of one header. The device store hands its JSON back as text. */
function linesOf(stored: unknown): string[] {
  let value = stored;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Everybody a stored address header names (`peopleOfHeader`), or `null` where the letter's headers hold no such line. */
export function headerPeople(stored: unknown): EmailAddress[] | null {
  const lines = linesOf(stored);
  return lines.length === 0 ? null : peopleOfHeader(lines);
}

/** The Message-ID a stored `In-Reply-To` names, as the columns spell one. */
export const answersIdOf = (stored: unknown): string | null => normalizeMessageId(linesOf(stored)[0]);

/** What a letter's stored headers say about its people beside the columns: see {@link headerFacts}. */
export interface HeaderFacts { from: unknown; replyTo: unknown; answers: unknown }
type PeopleFacts = Pick<MessageDTO, "replyTo" | "replyToUnclear" | "authors" | "answersId">;

/** Parses one header's lines, sharing a per-page map: the whole unchanged single line is the key, every answer is a fresh clone. */
function readOnce(lines: string[], cache?: Map<string, EmailAddress[]>): EmailAddress[] {
  if (lines.length === 0) return [];
  if (lines.length > 1 || cache === undefined) return peopleOfHeader(lines);
  const line = lines[0]!;
  const hit = cache.get(line);
  if (hit === undefined) {
    const parsed = peopleOfHeader(lines);
    cache.set(line, parsed);
    return parsed.map((p) => ({ ...p }));
  }
  return hit.map((p) => ({ ...p }));
}

/**
 * WHOM TO ANSWER AND WHO WROTE, off the stored headers, so letters stored long ago have it too. `replyTo` is empty where
 * the author named nobody else, and ABSENT where the block is not here to say (a letter gone from its server, a
 * mirror of an older server): a client then asks once and otherwise answers the author. `replyToUnclear` where the line
 * holds an address and still names nobody for certain. `authors` only for several.
 *
 * `cache` is a per-page map: one sync page repeats the same line — From or Reply-To — many times, and the key is
 * the whole unchanged single line. Every answer is cloned, so every letter gets its own objects.
 */
export function headerFacts(facts: HeaderFacts, cache?: Map<string, EmailAddress[]>): PeopleFacts {
  const lines = linesOf(facts.from);
  if (lines.length === 0) return {};
  const from = readOnce(lines, cache);
  const answersId = answersIdOf(facts.answers);
  const replyLines = linesOf(facts.replyTo);
  const replyTo = readOnce(replyLines, cache);
  const unclear = replyTo.length === 0 && replyLines.some((line) => line.includes("@"));
  return {
    replyTo, ...(unclear ? { replyToUnclear: true as const } : {}), ...(from.length > 1 ? { authors: from } : {}), ...(answersId ? { answersId } : {}),
  };
}

/** A stored recipient list with its groups opened: ingest keeps a group as one entry without an address. */
export function openGroups(people: EmailAddress[], stored: unknown, cache?: Map<string, EmailAddress[]>): EmailAddress[] {
  if (people.every((p) => p.address !== "")) return people;
  const members = readOnce(linesOf(stored), cache);
  return members.length === 0 ? people : members;
}

/** The facts as a paired desktop keeps them, beside the folder its row stands in. */
export function mirroredPeople(locator: unknown): PeopleFacts {
  const { replyTo, replyToUnclear, authors, answersId } = (locator ?? {}) as PeopleFacts;
  return {
    ...(Array.isArray(replyTo) ? { replyTo } : {}), ...(replyToUnclear === true ? { replyToUnclear } : {}), ...(Array.isArray(authors) ? { authors } : {}),
    ...(typeof answersId === "string" ? { answersId } : {}),
  };
}
