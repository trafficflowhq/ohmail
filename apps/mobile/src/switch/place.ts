/**
 * WHERE THE OTHER APP OPENS: a closed set. From a letter with an invitation, the calendar opens at that event; from an
 * event that came from mail, the mail opens at that letter; otherwise each app opens where it was left (`last`). The
 * direction is fixed: ohmail names an event, ohcal names a message or hands over a new draft, and a place that points the other way is
 * malformed. An id is a uuid's shape, read inside the receiver's own account, never trusted beyond that.
 *
 * The bridge, the native payload and the page share this grammar.
 */

import type { LinkedDraft } from "../shell/bridge-kinds";

export type SwitchPlace =
  | { readonly to: "compose"; readonly draft: LinkedDraft }
  | { readonly to: "last" }
  | { readonly to: "event"; readonly id: string }
  | { readonly to: "message"; readonly id: string };

export type ArrivedPlace = Exclude<SwitchPlace, { to: "last" }>;

/** Only the plain fields of an unsent letter, bounded as at mail link intake. */
function isDraft(value: unknown): value is LinkedDraft {
  if (typeof value !== "object" || !value || Array.isArray(value) || Object.keys(value).length !== 5) return false;
  const { to, cc, bcc, subject, body } = value as Partial<LinkedDraft>;
  const line = (s: unknown, limit: number) => typeof s === "string" && s.length <= limit && !/[\u0000-\u001f\u007f]/.test(s);
  return line(subject, 2000) && typeof body === "string" && body.length <= 100000 &&
    !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(body) &&
    [to, cc, bcc].every(list => Array.isArray(list) && list.length <= 64 && list.every(s => line(s, 320)));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A place this app may hand to its sibling: `from` is the sending app. */
export function isSwitchPlace(v: unknown, from: "ohmail" | "ohcal"): v is SwitchPlace {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  const keys = Object.keys(p);
  if (p.to === "last") return keys.length === 1;
  if (p.to === "compose") return from === "ohcal" && keys.length === 2 && isDraft(p.draft);
  const named = from === "ohmail" ? "event" : "message";
  return p.to === named && keys.length === 2 && typeof p.id === "string" && UUID.test(p.id);
}

/** Native sends this value as a direct extra or percent-encodes it in the sibling link fragment. */
export function encodePlace(p: SwitchPlace): string {
  if (p.to === "compose") return "compose:" + JSON.stringify(p.draft);
  return p.to === "last" ? "last" : `${p.to}:${p.id}`;
}

/** The word back to a place, judged as `from` sent it; anything else is null. */
export function decodePlace(word: unknown, from: "ohmail" | "ohcal"): SwitchPlace | null {
  if (typeof word !== "string" || word.length > 200000) return null;
  if (word.startsWith("compose:")) {
    try {
      const place = { to: "compose", draft: JSON.parse(word.slice("compose:".length)) };
      return isSwitchPlace(place, from) ? place : null;
    } catch {
      return null;
    }
  }
  if (word.length > 64) return null;
  if (word === "last") return { to: "last" };
  const at = word.indexOf(":");
  if (at < 0) return null;
  const place = { to: word.slice(0, at), id: word.slice(at + 1) };
  return isSwitchPlace(place, from) ? place : null;
}
