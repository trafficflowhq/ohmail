import type { MimeStructure } from "../types.js";

/** A tree deeper or larger than this is refused: mailparser stops at 1 000 nodes, Dovecot nests 100. */
export const MAX_STRUCTURE_DEPTH = 100;
export const MAX_STRUCTURE_NODES = 2000;

class Unusable extends Error {
  override readonly name = "Unusable";
}

/** The value without the spaces and tabs around it, walked by hand: a long run of blanks inside a name costs one pass. */
function unpad(s: string): string {
  const blank = (i: number): boolean => s[i] === " " || s[i] === "\t";
  let from = 0;
  let to = s.length;
  while (from < to && blank(from)) from++;
  while (to > from && blank(to - 1)) to--;
  return s.slice(from, to);
}

/** A fold continuation joins: a line break with blanks becomes one space, in a name or a value. */
const unfold = (s: string): string => s.replace(/\r?\n[ \t]+/g, " ");

/** Rank of a name as a charset label: 0 exact, 1 padded, 2 folded onto the next line, -1 not one. */
function charsetRank(key: string): number {
  if (key === "charset") return 0;
  if (unpad(key) === "charset") return 1;
  return unpad(unfold(key)) === "charset" ? 2 : -1;
}

/** Own string-valued entries only, keys lowercased; anything else a server sent is dropped.
 * Content parameters also pick the charset label, ranked by the name: exact, then padded, then one
 * folded onto the next line, each only with a value that has a nonblank part (a repeated name keeps
 * its last value), so a blank canonical value does not mask a usable label. */
function paramsOf(v: unknown, content: boolean): Record<string, string> {
  if (v === null || typeof v !== "object") return {};
  let winner: { key: string; value: string; rank: number } | undefined;
  const pairs = Object.entries(v as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([k, val]) => {
      const key = k.toLowerCase();
      if (content) {
        const rank = charsetRank(key);
        const unfolded = unfold(val);
        const beats = winner === undefined || rank < winner.rank || key === winner.key;
        if (rank >= 0 && /[^ \t]/.test(unfolded) && beats) {
          winner = { key, value: QUOTED_CHARSET.exec(unfolded)?.[2] ?? val, rank };
        }
      }
      return [key, val];
    });
  const params = Object.fromEntries(pairs);
  if (!content || winner === undefined) return params;
  return { ...params, charset: winner.value };
}

/** A matching pair of single or double quotes around a charset token is a label some servers add; strip that pair only. */
const QUOTED_CHARSET = /^[ \t]*(['"])[ \t]*([A-Za-z0-9._:-]+)[ \t]*\1[ \t]*$/;

/** A server may pad a token with spaces or tabs; trim, lowercase, and blank means absent. */
function tokenOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/^[ \t]+|[ \t]+$/g, "").toLowerCase();
  return t === "" ? null : t;
}

/** A padded "major / minor" leaf type is one type; multipart and message keep their token as sent. */
const PADDED_TYPE = /^([^\s/;]+)[ \t]*\/[ \t]*([^\s/;]+)$/;
function typeOf(v: unknown): string {
  const t = tokenOf(v);
  if (t === null) return "";
  const m = PADDED_TYPE.exec(unfold(t));
  if (m === null) return t;
  if (m[1] === "multipart" || m[1] === "message") return t;
  return `${m[1]}/${m[2]}`;
}

/**
 * imapflow's parsed BODYSTRUCTURE node → {@link MimeStructure}, keeping what the server said and
 * dropping what imapflow derived: its `part` label is NOT the server's section for an rfc822's
 * encapsulated body (it reuses the wrapper's path), so sections are re-derived from the tree.
 * `undefined` for no structure, a node that is not one, or a tree past the two bounds above —
 * the caller then has no structure, which ingest logs as such.
 */
export function structureOf(node: unknown): MimeStructure | undefined {
  let count = 0;
  const walk = (n: unknown, depth: number): MimeStructure => {
    if (n === null || typeof n !== "object") throw new Unusable();
    count += 1;
    if (count > MAX_STRUCTURE_NODES || depth > MAX_STRUCTURE_DEPTH) throw new Unusable();
    const o = n as Record<string, unknown>;
    const kids = Array.isArray(o.childNodes) ? o.childNodes : [];
    return {
      type: kids.length === 0 ? typeOf(o.type) : (typeof o.type === "string" ? (tokenOf(o.type) ?? "") : ""),
      encoding: tokenOf(o.encoding),
      params: paramsOf(o.parameters, true),
      id: typeof o.id === "string" ? o.id : null,
      disposition: (() => {
        const t = tokenOf(o.disposition);
        return t === null ? null : { type: t, params: paramsOf(o.dispositionParameters, false) };
      })(),
      size: typeof o.size === "number" && Number.isFinite(o.size) ? o.size : null,
      children: kids.map((k) => walk(k, depth + 1)),
    };
  };
  try {
    return node === undefined || node === null ? undefined : walk(node, 0);
  } catch (err) {
    if (err instanceof Unusable) return undefined;
    throw err;
  }
}
