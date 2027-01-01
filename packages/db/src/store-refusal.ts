/** Which rule of the store refused a row, and the index that is taken where the store names one. */
export type StoreRefusal = { readonly why: "taken" | "parent_gone" | "empty"; readonly index: string | null };

const BY_STATE: Readonly<Record<string, StoreRefusal["why"] | undefined>> = {
  "23505": "taken", "23503": "parent_gone", "23502": "empty",
};
const BY_WORDS: Readonly<Record<string, StoreRefusal["why"] | undefined>> = {
  "UNIQUE": "taken", "FOREIGN KEY": "parent_gone", "NOT NULL": "empty",
};
const SQLITE = /^ERR_(?:INTERNAL_)?SQLITE_ERROR$/;
const SQLITE_WORDS = /\b(UNIQUE|FOREIGN KEY|NOT NULL) constraint failed(?:: index '([^']+)')?/;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * WHY A STORE REFUSED A ROW, the same answer on both stores. Postgres says it by SQLSTATE beside the constraint's name. A
 * device's SQLite has one code for every refusal and says the rest in its message, which is the library's own fixed
 * English; a place that knew Postgres's numbers alone answered a phone with the raw error. The first coded error under
 * what a driver wraps around it is the one that counts.
 */
export function storeRefusalOf(err: unknown): StoreRefusal | null {
  for (let e: unknown = err, depth = 0; e !== null && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code: coded, constraint, constraint_name: named, message } = e as Record<string, unknown>;
    const code = text(coded);
    if (code === null) continue;
    if (SQLITE.test(code)) {
      const [, rule, index] = SQLITE_WORDS.exec(text(message) ?? "") ?? [];
      const why = rule === undefined ? undefined : BY_WORDS[rule];
      return why === undefined ? null : { why, index: index ?? null };
    }
    const why = BY_STATE[code];
    return why === undefined ? null : { why, index: text(constraint) ?? text(named) };
  }
  return null;
}
