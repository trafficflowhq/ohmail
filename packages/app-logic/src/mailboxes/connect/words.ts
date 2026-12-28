/** The catalogue's own words, in the shape {@link Said} carries them. */
import type { Said } from "./refusal.js";

export const mailboxes = (key: string, values?: Readonly<Record<string, string | number>>): Said =>
  values === undefined ? { ns: "mailboxes", key } : { ns: "mailboxes", key, values };
