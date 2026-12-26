/**
 * THE PANE'S TIMES, in the reader's own language and zone, which the shell hands in: how long ago (with the exact
 * time for a tooltip), the day something became true, and the stamp of when a check last ran. An unparseable instant
 * is said as it came, or as a dash: a sentence with a wrong time would be a claim.
 */
import { appointmentStamp, dateStamp, dateTimeStamp, zonedDayNumber } from "@ohmail/client-engine";

export interface Stamps {
  /** The catalogue's words for an age too young for a unit. */
  readonly justNow: string;
  /** "2 minutes ago", and the exact time beside it. */
  ago(iso: string, now: number): { readonly rel: string; readonly abs: string };
  /** The day, with no clock on it; a dash for none. */
  day(iso: string | null | undefined): string;
  /** "18:40" today, "Mon 18:40" inside the week, "3 Aug, 18:40" past it; empty for an unreadable instant. */
  when(iso: string, now: number): string;
}

/** `justNow` is the catalogue's own words for an age too young for a unit. */
export function stampsOf(locale: string, timeZone: string, justNow: string): Stamps {
  return {
    justNow,
    ago: (iso, now) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return { rel: iso, abs: iso };
      const abs = dateTimeStamp(d, timeZone, locale);
      // A stamp well past the device clock is a clock difference, not an age: say the time, not "just now".
      if (d.getTime() - now >= 45_000) return { rel: abs, abs };
      const secs = Math.max(0, Math.round((now - d.getTime()) / 1000));
      if (secs < 45) return { rel: justNow, abs };
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
      if (secs < 3600) return { rel: rtf.format(-Math.round(secs / 60), "minute"), abs };
      if (secs < 86400) return { rel: rtf.format(-Math.round(secs / 3600), "hour"), abs };
      // Local days, not whole 24h: a check near midnight is "yesterday" though more than a day passed.
      const days = zonedDayNumber(new Date(now), timeZone) - zonedDayNumber(d, timeZone);
      return { rel: rtf.format(-days, "day"), abs };
    },
    day: (iso) => {
      if (!iso) return "—";
      const at = new Date(iso);
      if (Number.isNaN(at.getTime())) return "—";
      return dateStamp(at, timeZone, locale);
    },
    when: (iso, now) => {
      const at = new Date(iso);
      if (Number.isNaN(at.getTime())) return "";
      return appointmentStamp(at, new Date(now), timeZone, locale);
    },
  };
}
