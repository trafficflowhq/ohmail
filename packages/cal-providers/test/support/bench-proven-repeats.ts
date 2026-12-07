import type { ProvenRepeats } from "@ohmail/cal-providers";

export const BENCH_CALDAV_PLACE = "caldav:127.0.0.1:8821";

/** The shapes in the recorded CalDAV stand-in proof. */
export const BENCH_PROVEN_REPEATS = {
  [BENCH_CALDAV_PLACE]: [
    "daily/count",
    "daily/never",
    "daily/until",
    "every_n_days/count",
    "every_n_days/never",
    "every_n_days/until",
    "monthly_by_date/count",
    "monthly_by_date/never",
    "monthly_by_date/until",
    "monthly_last_weekday/count",
    "monthly_last_weekday/never",
    "monthly_last_weekday/until",
    "monthly_late_date/count",
    "monthly_late_date/never",
    "monthly_late_date/until",
    "monthly_nth_weekday/count",
    "monthly_nth_weekday/never",
    "monthly_nth_weekday/until",
    "weekdays/count",
    "weekdays/never",
    "weekdays/until",
    "weekly/count",
    "weekly/never",
    "weekly/until",
    "weeks_on_days/count",
    "weeks_on_days/never",
    "weeks_on_days/until",
    "yearly_by_date/count",
    "yearly_by_date/never",
    "yearly_by_date/until",
    "yearly_by_weekday/count",
    "yearly_by_weekday/never",
    "yearly_by_weekday/until",
  ],
} as const satisfies ProvenRepeats;
