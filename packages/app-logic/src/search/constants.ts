/** SEARCH'S NUMBERS AND SHAPES: how long typed text waits, how long a pass may stand, and the two typed shapes it reads. */
import { STORE_ANSWER_TIMEOUT_MS } from "@ohmail/client-engine";

/** The orders the store answers in, in the order a person is offered them. */
export { SERVER_SEARCH_SORTS as SEARCH_SORTS } from "@ohmail/client-engine";

/**
 * One archive request per SETTLED query: a key inside the wait restarts it. 100 ms, so the page
 * fits the 250 ms budget to the rendered list; a pause longer than that between keys costs the
 * store one page, its count and facets held (`STORE_SEARCH_FOLLOWUP_HOLD_MS`).
 *
 * `GET /search` is `cost: "read"`, but cost is about volume: a request per keystroke would be ~7
 * RRF queries for "invoice". The local pass covers the typing; this covers the question.
 */
export const ARCHIVE_DEBOUNCE_MS = 100;

/**
 * How long "Searching your whole mailbox…" may stand — the ceiling on the `searching` state.
 * Reported: the sentence never resolved — `searching` was a state only a SETTLED promise could
 * replace, and `searchServer` never rejects, which is no shape at all for a request that does not
 * come back (a dropped connection, a sleeping device). Fifteen seconds: several times the slowest
 * honest `GET /search`, short enough that the person still has the question in mind. A LATE answer
 * still wins — the timer replaces the sentence, it does not cancel the request: the sentence is
 * about this request, not the session.
 */
export const ARCHIVE_TIMEOUT_MS = STORE_ANSWER_TIMEOUT_MS;

/** How near the end of the list (px) the next store page is asked for. */
export const PAGE_AHEAD_PX = 480;

const HOST_LABEL = String.raw`(?:[a-z0-9_-]|[^\x00-\x7f\s\p{Ps}\p{Pe}\p{Pi}\p{Pf}])*(?:[a-z0-9_-]|(?![\x00-\x7f])[\p{L}\p{M}\p{N}\p{S}\u00b7\u0375\u05f3\u05f4\u30fb])`;

/**
 * One mailbox and nothing else: no scheme (`http:`, `ftp:` …), no angle brackets, no parentheses around it, no
 * trailing comma, no markup (`**`, backticks) and no notes after a backslash. The local part is one quoted string
 * (a space or an @ inside is fine) or one unquoted name; the whole address still may not wear quotes. The host is
 * at least two labels joined by dots: letters, digits, underscore and hyphen, or any non-ASCII mark of its own
 * (the middle dot of `col·legi`) — except punctuation classes (open, close, initial and final quotes), so a paste
 * wrapped in curly or corner quotes is not taken as an address. A label must end in a mark that can finish one:
 * ASCII letters, digits, `_` or `-`, or a letter, combining mark, number or symbol of another script, or one of the
 * five marks a domain may hold (middle dots, the Hebrew geresh and gershayim, the Greek numeral sign) — so a
 * trailing fullwidth comma, ideographic full stop, Arabic comma or zero-width space is not part of the address.
 * The query shape whose empty state may offer the address door.
 */
export const ADDRESS_QUERY = new RegExp(
  String.raw`^(?![a-z][a-z0-9+.-]*:)(?:"(?:[^"\\\r\n]|\\[^\r\n])+"|[^\s@<>(),;:"\[\]\\]+)@${HOST_LABEL}(?:\.${HOST_LABEL})+$`,
  "iu",
);
