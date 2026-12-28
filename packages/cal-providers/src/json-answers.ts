/**
 * What the two providers that answer in JSON share (Google, and Microsoft beside it): the refusal's
 * shape, the short sign-in for one call, the body as one object, and the few values both write the
 * same way. A refusal carries a word and a number, never the answer's text.
 */
import { isValidWall, MS_PER_SECOND, wallSeconds, type Component } from "@ohmail/cal-core";
import { MAX_URL_CHARS } from "./limits.js";
import type { Connection, LeftReason } from "./port.js";
import type { ProviderRefusal } from "./refusals.js";

export interface Refused {
  readonly ok: false;
  readonly reason: ProviderRefusal;
  readonly retryAfterMs: number | null;
}
export const refuse = (reason: ProviderRefusal, retryAfterMs: number | null = null): Refused => ({ ok: false, reason, retryAfterMs });

/** What a short sign-in may be made of to stand in a header: visible ASCII, no space, no line break. */
const HEADER_SAFE = /^[\x21-\x7e]{1,4096}$/;

/** The short sign-in for one call of the port, from the connection's own port. Nothing of it is kept. */
export async function bearerOf(c: Connection, signal: AbortSignal): Promise<{ readonly ok: true; readonly token: string } | Refused> {
  if (c.credential.kind !== "bearer") return refuse("sign_in_refused");
  const answer = await c.credential.accessToken(signal);
  if (!answer.ok) return refuse(answer.reason, answer.retryAfterMs);
  return HEADER_SAFE.test(answer.token) ? answer : refuse("sign_in_refused");
}

/** An id as the one segment of a path it may be, or `null` for a text that is no id at all (half a character, which no address can carry). */
export function pathSegment(id: string): string | null {
  try {
    return encodeURIComponent(id);
  } catch {
    // Not well-formed text: it names nothing at any provider.
    return null;
  }
}

/** A provider's own ceiling for an id is 1,024 characters at Google and far less at Microsoft; a longer one is no id of theirs. */
export const MAX_PROVIDER_ID_CHARS = 1024;

export type Left = { readonly id: string; readonly reason: LeftReason; readonly series?: string | null };
/**
 * A record that is left out, named by its id whole: a reading of the whole calendar spares the
 * stored object of that id, so a part of the id would name nothing (Microsoft's ids share their
 * first hundred characters across a mailbox). Only what is past the ceiling and so no id at all is
 * cut to it, so that a megabyte is never handed on.
 */
export const leftOut = (id: string, reason: LeftReason, series?: string | null): Left => ({ id: id.slice(0, MAX_PROVIDER_ID_CHARS), reason, ...(series !== undefined && { series }) });

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

/** An answer's body as the one JSON object it should be, or `null`. UTF-8; a prefix of JSON blanks and byte-order marks before the object goes, nothing else. */
export function jsonOf(body: Uint8Array): Json | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body).replace(/^[ \t\r\n\uFEFF]+/u, "");
    const read: unknown = JSON.parse(text);
    return isRecord(read) ? read : null;
  } catch {
    // No JSON, or no UTF-8: the answer is not what was asked for, whatever it is.
    return null;
  }
}

/** A text that is there and not empty. */
export const filled = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

// Compatibility extension: Graph writes some numeric offsets without the final colon (+0545); only that colon is optional here.
// One literal ASCII space is also taken between date and clock time, where odd servers write one instead of T.
// Another: Google writes some times to the minute only; seconds and fraction go optional together, the offset stays required, and the fraction reads a dot or a comma alike.
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,12})?)?([Zz]|[+-]\d{2}:?\d{2})$/;
/** No RFC 3339 time this parser takes is longer: a date, a clock time, twelve fraction digits, a numeric offset. */
const RFC3339_MAX_CHARS = 38;

/** Padding a server may write around the time: wide room for indentation, still a finite refusal. */
const RFC3339_PADDED_MAX_CHARS = 64;

/** The moment an RFC 3339 time names, in epoch milliseconds to the second, or `null`. No clock and no `Date` is asked. */
export function instantOfRfc3339(value: string): number | null {
  if (value.length > RFC3339_PADDED_MAX_CHARS) return null;
  // Padding a server may write around the time is not part of it: the trim reads the time itself.
  const time = value.trim();
  if (time.length > RFC3339_MAX_CHARS) return null;
  const m = RFC3339.exec(time);
  if (m === null) return null;
  // A minute-only time writes no seconds at all; it stands for the start of its minute.
  const second = Number(m[6] ?? 0);
  if (second > 60) return null;
  const wall = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Number(m[4]), minute: Number(m[5]), second: Math.min(second, 59) };
  if (!isValidWall(wall)) return null;
  // A five-character offset (+0545) gets its colon restored, so the checks below see one form only.
  const compact = m[7]!;
  const offset = compact.length === 5 ? `${compact.slice(0, 3)}:${compact.slice(3)}` : compact;
  // Past 23 hours or 59 minutes an offset names no zone, and no provider writes one.
  if (offset.length === 6 && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) return null;
  const east = offset === "Z" || offset === "z" ? 0 : (offset.startsWith("-") ? -1 : 1) * (Number(offset.slice(1, 3)) * 3600 + Number(offset.slice(4, 6)) * 60);
  return (wallSeconds(wall) - east) * MS_PER_SECOND;
}

/** RFC 5321: a longer text is no mail address. */
const ADDRESS_MAX_CHARS = 254;
/** One address and nothing else: no space, no bracket, no query, no control character. Each class shuts out the at sign, so the scan is one pass. */
const ADDRESS = /^[^\s@<>"?\u0000-\u001f\u007f]+@[^\s@<>"?\u0000-\u001f\u007f]+$/;

/** A person's mail address as an invitation may carry it, or `undefined`. */
export function addressOf(v: unknown): string | undefined {
  const address = filled(v);
  return address !== undefined && address.length <= ADDRESS_MAX_CHARS && ADDRESS.test(address) ? address : undefined;
}

/** A link to a call as the provider wrote it: https and nothing a line could break on, or `undefined`. */
export function callLinkOf(v: unknown): string | undefined {
  const link = filled(v);
  return link !== undefined && link.length <= MAX_URL_CHARS && /^https:\/\/[^\s\u0000-\u001f\u007f]+$/.test(link) ? link : undefined;
}

/** The longest a provider lets a reminder ring ahead: four weeks, Google's and Outlook's ceiling alike. */
export const MAX_REMINDER_MINUTES = 40_320;

/**
 * A reminder a provider keeps as a number of minutes before the start, as the calendar's own
 * reminder: shown, or for `mail` sent. `null` for a number no provider writes.
 */
export function reminderOf(raw: unknown, mail = false): Component | null {
  // Some servers quote the minutes; a short text that reads back as itself stands for the number.
  const parsed = typeof raw === "string" && raw.length <= 5 ? Number(raw) : raw;
  const minutes = typeof raw === "string" && String(parsed) === raw ? parsed : raw;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0 || minutes > MAX_REMINDER_MINUTES) return null;
  const line = (name: string, value: string) => ({ name, params: [], value });
  return {
    name: "VALARM",
    properties: [line("ACTION", mail ? "EMAIL" : "DISPLAY"), line("DESCRIPTION", "Reminder"), line("TRIGGER", minutes === 0 ? "PT0S" : `-PT${minutes}M`)],
    components: [],
  };
}
