/**
 * A CUSTOMER MAIL'S SWITCH, as one pass reads it: `log` counts what it would send and writes nothing; `send`
 * carries its start date and reaches only what began at or after it, so a switch-on never mails about the past.
 * `send` without one that is an instant is `refused`: it mails nobody, never everybody. `log` keeps a date it can
 * read, for its count.
 */
export type MailSwitch =
  | { mode: "log"; since: Date | null }
  | { mode: "send"; since: Date }
  | { mode: "refused"; why: "not_set" | "not_an_instant" };

/** A full ISO 8601 instant with its zone, as `toISOString` or `date -Iseconds` prints it, each field in range. */
const ISO_INSTANT =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * The switch from the host's two values. The date is read only as a full instant with its zone: a
 * date alone, a number or a local time can name an earlier instant than meant, and an earlier one
 * reaches what was to be held. The 30th of February is no day, where `Date.parse` reads the
 * 2nd of March.
 */
export function readMailSwitch(mode: "log" | "send" | undefined, since: string | null | undefined): MailSwitch {
  const text = since?.trim() ?? "";
  const m = ISO_INSTANT.exec(text);
  const ms = m && new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).getUTCDate() === +m[3]! ? Date.parse(text) : Number.NaN;
  const at = Number.isFinite(ms) ? new Date(ms) : null;
  if (mode !== "send") return { mode: "log", since: at };
  if (at !== null) return { mode: "send", since: at };
  return { mode: "refused", why: text === "" ? "not_set" : "not_an_instant" };
}
