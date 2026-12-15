/**
 * A `mailto:` link, read into a compose prefill — RFC 6068, read defensively, and the ONE reading
 * every surface takes: the desktop's OS handler and in-window links, the web shell's link seam and
 * the phone's message frame. Any web page or sender can compose one, so the contract is what the
 * OUTPUT can never contain. PLAIN STRINGS ONLY: five text fields; `attach`, `content-type` and every
 * other header a URI can carry are DROPPED. NO CONTROL CHARACTERS in single-line fields (CR/LF is
 * the header-injection shape; the body keeps `\n` and `\t` only). BOUNDED here, not in a hang. `+`
 * IS A PLUS (percent-encoding only); SPLIT FIRST, DECODE SECOND — `%26` is text, not a header.
 * Imports nothing, so every graph compiles it from source (`package.json` `//mailto`).
 */

/** Whether a string names the `mailto:` scheme — the one test every surface's link seam asks. */
export function isMailto(raw: string): boolean {
  return /^mailto:/i.test(raw);
}

export interface MailtoDraft {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

/* The caps. Generous against every real link, and small against every hostile one. */
const MAX_RECIPIENTS = 64;
/** RFC 5321's forward-path limit; anything longer is not an address a server would take. */
const MAX_ADDRESS = 320;
const MAX_SUBJECT = 2_000;
const MAX_BODY = 100_000;

/**
 * The prefill a mailto string asks for, or null when the string is not a mailto at all.
 *
 * A bare `mailto:` returns an EMPTY draft rather than null: the click still means "compose",
 * and an empty compose is what that click has always opened.
 */
export function parseMailto(raw: unknown): MailtoDraft | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!isMailto(trimmed)) return null;
  let rest = trimmed.slice("mailto:".length);
  /* Not RFC 6068 — the RFC has no authority part — but `mailto://addr` is what some launchers
     and older apps produce, and refusing it would drop the address on exactly the clicks this
     handler exists for. Two literal slashes and nothing else is tolerated. */
  if (rest.startsWith("//")) rest = rest.slice(2);

  const draft: MailtoDraft = { to: [], cc: [], bcc: [], subject: "", body: "" };

  const q = rest.indexOf("?");
  addAddresses(draft.to, decodeLoose(q === -1 ? rest : rest.slice(0, q)));

  /* First occurrence wins for the single-valued fields, and that is a decision, not an accident:
     with "last wins", a link could bury the subject a person will see under one they skimmed past
     in the URL preview. Recipient headers APPEND, which is the RFC's own reading of repeated
     `to=`. */
  let subjectSeen = false;
  let bodySeen = false;
  const query = q === -1 ? "" : rest.slice(q + 1);
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = decodeLoose(eq === -1 ? pair : pair.slice(0, eq)).trim().toLowerCase();
    const value = eq === -1 ? "" : decodeLoose(pair.slice(eq + 1));
    switch (key) {
      case "to":
        addAddresses(draft.to, value);
        break;
      case "cc":
        addAddresses(draft.cc, value);
        break;
      case "bcc":
        addAddresses(draft.bcc, value);
        break;
      case "subject":
        if (!subjectSeen) {
          subjectSeen = true;
          draft.subject = oneLine(value).slice(0, MAX_SUBJECT);
        }
        break;
      case "body":
        if (!bodySeen) {
          bodySeen = true;
          draft.body = bodyText(value).slice(0, MAX_BODY);
        }
        break;
      default:
        /* DROPPED, deliberately, whatever it is. See the header: every other name is an
           instruction from the link's author, and instructions do not ride a click. */
        break;
    }
  }
  return draft;
}

/** True when the draft asks for nothing — the caller opens a plain empty compose. */
export function emptyDraft(d: MailtoDraft): boolean {
  return d.to.length === 0 && d.cc.length === 0 && d.bcc.length === 0 && !d.subject && !d.body;
}

/**
 * Percent-decoding that survives a malformed link.
 *
 * `decodeURIComponent` over the whole string throws on the first bad escape, and a thrown parse
 * is a dropped click. So decoding happens per RUN of escapes — a run is the unit UTF-8 needs,
 * since one character can be several `%XX` in a row — and a run that does not decode stays as it
 * was typed, visible in the field rather than vanished.
 */
function decodeLoose(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** One line of text: every control character — below 0x20, DEL, 0x80–0x9F — collapses to a space. */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

/**
 * Multi-line text: `%0D%0A` (the RFC's line break) and bare CR both become `\n`; `\n` and `\t`
 * survive; every other control character is removed.
 */
function bodyText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, "\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
  );
}

/** Count the same entries the editable recipient field will send, including encoded separators. */
function addAddresses(into: string[], list: string): void {
  for (const part of recipientParts(oneLine(list))) {
    const entry = part.text.trim();
    if (!entry || !entry.includes("@") || entry.length > MAX_ADDRESS) continue;
    if (into.length >= MAX_RECIPIENTS) return;
    into.push(entry);
  }
}

/** Skip quoted separators and escaped quotes, stopping at a hard line boundary. */
function closingQuote(raw: string, start: number): number {
  for (let i = start + 1; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\r" || c === "\n") break;
    if (c === '"') return i;
    if (c === "\\" && raw[i + 1] !== "\r" && raw[i + 1] !== "\n") i++;
  }
  return -1;
}

/** The last part, even when empty, is the text still being edited. */
export function recipientParts(raw: string, paste = false): { text: string; open: boolean }[] {
  const parts = [];
  const bare = /[ \t]*[^\s<>,;"@]+@[^\s<>,;"@]+[ \t]*(?=[,;\r\n\t]|$)/y;
  let start = 0;
  let depth = 0;
  let malformed = false;
  let hasAddress = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      const end = i === start || /\s/.test(raw[i - 1]!) ? closingQuote(raw, i) : -1;
      if (end < 0) malformed = true;
      else i = end;
    } else if (c === "<") {
      depth++;
    } else if (c === ">") {
      if (depth > 0) depth--;
      else malformed = true;
    } else if (c === "@") {
      hasAddress = true;
    } else if (c === "\r" || c === "\n" || c === "," || c === ";" || (paste && c === "\t")) {
      // Keep an unfinished name together unless an address precedes the separator
      // or the next part is a standalone address. Never clear the error on the first chip.
      const open = malformed || depth > 0;
      if (open && !hasAddress && c !== "\r" && c !== "\n") {
        bare.lastIndex = i + 1;
        if (!bare.test(raw)) continue;
      }
      parts.push({ text: raw.slice(start, i), open });
      start = i + 1;
      depth = 0;
      malformed = false;
      hasAddress = false;
    }
  }
  parts.push({ text: raw.slice(start), open: malformed || depth > 0 });
  return parts;
}
