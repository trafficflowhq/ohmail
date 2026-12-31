/**
 * The signature on an outgoing message — state model and serialization.
 * Every compose surface offers the stored text (`mailboxes.signature`) as a
 * distinct, removable block; all clients derive the block and seal the send
 * here. States: `following` (the resolved sending mailbox's text, derived
 * per render), `edited`, `removed` — the user's choice wins over any From
 * switch, held per message. What is shown is what ships:
 * {@link effectiveSignature} answers the block, {@link withSignature} seals
 * both send halves; {@link effectiveSignatureHtml}: markup, `following` only.
 * {@link withoutSignature} is the seal's exact inverse — for the row a refusal
 * left holding the pressed words.
 */

export type SignatureState =
  | { kind: "following" }
  | { kind: "edited"; text: string }
  | { kind: "removed" };

/** The resting state — one shared object so resets don't mint per-render identities. */
export const SIG_FOLLOWING: SignatureState = { kind: "following" };

/**
 * WHAT THE BLOCK SHOWS — and therefore what the send appends. `null` is "no block": removed,
 * edited down to nothing, a sender that stores nothing, or a sender nothing can name.
 *
 * An `edited` text that is blank after trimming answers `null` rather than the whitespace:
 * deleting every character of the block is the removal gesture performed with the keyboard,
 * and shipping a message whose tail is two newlines and some spaces would be serializing a
 * block the screen no longer shows.
 */
export function effectiveSignature(
  state: SignatureState,
  signatures: Readonly<Record<string, string>>,
  mailboxId: string | null,
): string | null {
  if (state.kind === "removed") return null;
  if (state.kind === "edited") return state.text.trim().length > 0 ? state.text : null;
  if (mailboxId === null) return null;
  const stored = signatures[mailboxId];
  return stored !== undefined && stored.trim().length > 0 ? stored : null;
}

/**
 * What the block renders as markup — `null` for "no markup here", which is
 * every case except one: `following` with a resolved mailbox that stores
 * markup. Separate from {@link effectiveSignature} rather than a second
 * field on it: the text half of the send always carries the text, the html
 * half carries this when non-null — one return would let a caller take the
 * markup and forget the text, breaking `multipart/alternative` by
 * construction. Blank-after-trimming markup answers `null`: an empty
 * `<p></p>` is markup and no signature.
 */
export function effectiveSignatureHtml(
  state: SignatureState,
  signaturesHtml: Readonly<Record<string, string>>,
  mailboxId: string | null,
): string | null {
  // The reader spoke — their words are plain text and BOTH halves carry them. See the header.
  if (state.kind !== "following") return null;
  if (mailboxId === null) return null;
  const stored = signaturesHtml[mailboxId];
  return stored !== undefined && stored.trim().length > 0 ? stored : null;
}

/** The five characters that stop signature text from becoming markup when it joins the html. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * What the block renders as markup — `null` for "no markup here", which is
 * every case except `following` with a mailbox that stores markup. Separate
 * from {@link effectiveSignature}: the text half of the send always carries
 * the text, the html half carries this when non-null — one combined return
 * would let a caller take the markup and forget the text, breaking
 * `multipart/alternative` by construction. Blank-after-trimming markup
 * answers `null`: an empty `<p></p>` is markup and no signature.
 */
const NBSP = "\u00a0";
function expandTabs(line: string): string {
  let out = "";
  for (const ch of line) {
    if (ch === "\t") out += " ".repeat(4 - (out.length % 4));
    else out += ch;
  }
  return out;
}
function preserveWhitespace(escapedLine: string): string {
  return escapedLine
    .replace(/ {2}/g, ` ${NBSP}`)
    .replace(/^ /, NBSP);
}
export function signatureHtml(sig: string): string {
  return `<p>${sig.split("\n").map((l) => preserveWhitespace(escapeHtml(expandTabs(l)))).join("<br>")}</p>`;
}

/**
 * Seal the signature into the mutation — the one place the block's text joins the message. `sig === null` returns the
 * mutation UNCHANGED (the same object, so the no-signature request is byte-identical on the wire). Otherwise the
 * plain body gains `\n\n` + the text, and a rich body — when the mutation carries one — gains markup: the server
 * derives the delivered plaintext from the markup, so a rich send appending to `body` alone would show the signature
 * locally and drop it from what recipients read. The text half is never the markup: `sig` goes onto `body` in both
 * branches, because `body` is the `text/plain` part and its reader must see words rather than tags. A plain body
 * with a plain signature stays plain. A formatted signature adds an HTML part for the whole letter.
 */

/**
 * Structural over the two fields it touches, so the webapp's `MailSend` plan and the engine's own mutation both
 * satisfy it unchanged.
 */

/**
 * The third argument is the mailbox's stored markup, or nothing. `sigHtml` is
 * {@link effectiveSignatureHtml}'s answer — markup the Settings editor wrote, already reduced to
 * the compose grammar by the server that stored it and reduced again on the way out
 * (`sanitizeOutboundHtml` is idempotent, so this is never the only gate). Absent, `undefined`
 * or `null` takes {@link signatureHtml}'s escaped text path — what every caller did before this
 * argument existed — so the two-argument call is
 * byte-identical to the one it replaced.
 */
export function withSignature<M extends { body: string; html?: string | null }>(
  m: M, sig: string | null, sigHtml?: string | null,
): M {
  if (sig === null) return m;
  const marked = sigHtml !== undefined && sigHtml !== null && sigHtml.trim().length > 0;
  const tail = marked ? sigHtml : signatureHtml(sig);
  const rich = typeof m.html === "string" && m.html !== "";
  return {
    ...m,
    body: `${m.body}\n\n${sig}`,
    // A rich body gains the markup. A plain body stays plain unless the signature itself is
    // formatted: then the words are escaped into markup with their line breaks and spaces, so
    // the letter goes out formatted as the block showed it. Never appended to `null` or "":
    // that became "null<p>…", or an html part holding only the signature.
    ...(rich ? { html: m.html + tail } : marked ? { html: signatureHtml(m.body) + tail } : {}),
  };
}

/**
 * THE EXACT INVERSE OF {@link withSignature}, for the row a refusal left: the press sealed the
 * signature into the row's words, and this takes that seal off again — the letter then stands as
 * it stood before the press. `null` where there is nothing to take off: no `sig`, a body that does
 * not end with the very `"\n\n" + sig` the press appended, or an html half that does not end with
 * the markup the press appended (the letter's own words changed on the way — guessing is not
 * ours). A plain letter whose html exists only because the signature was formatted comes back
 * plain: what its html was before the press — absent, `null` or `""` — cannot be known, so it
 * answers `""`, the plain answer. `html` absent or `null` rides through as it was: a plain press
 * never touched it.
 */
export function withoutSignature(
  letter: { body: string; html?: string | null },
  sig: string | null,
  sigHtml?: string | null,
): { body: string; html?: string | null } | null {
  if (sig === null) return null;
  const tail = `\n\n${sig}`;
  const markup =
    sigHtml !== undefined && sigHtml !== null && sigHtml.trim().length > 0 ? sigHtml : signatureHtml(sig);
  const html = letter.html;
  if (letter.body.endsWith(tail)) {
    const body = letter.body.slice(0, letter.body.length - tail.length);
    if (html === undefined) return { body };
    if (html === null) return { body, html: null };
    // The markup the press appended, or the words escaped because the signature was formatted.
    if (html === "" || html === `${signatureHtml(body)}${markup}`) return { body, html: "" };
    if (html.endsWith(markup)) return { body, html: html.slice(0, -markup.length) };
  }
  if (!html) return null;
  /* As the server keeps a formatted letter: its own spacing stands in the tags, and the words are read from them. */
  const rest = withoutSpacing(html);
  const end = withoutSpacing(markup);
  const words = `\n${letter.body}`;
  const at = words.lastIndexOf(`\n${sig.trim().split("\n", 1)[0]!.trimEnd()}`);
  if (at < 0 || !rest.endsWith(end)) return null;
  const body = words.slice(1, at).trimEnd();
  const bare = rest.slice(0, -end.length);
  return { body, html: bare === signatureHtml(body) ? "" : bare };
}

/** Markup without the inline spacing the server writes into its blocks; the next save writes it again. */
function withoutSpacing(html: string): string {
  return html.replace(/(<(?:p|ul|ol|h[1-3]|hr|pre)\b[^>]*?) style="[^"]*"/g, "$1");
}
