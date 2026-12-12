import type { Text } from "../text/index.js";

/** Keep the catalogue's named days and week. Imported alarms can fall on any other whole hour. */
export function alertInterval(t: Text, minutes: number) {
  return minutes > 0 && minutes % 60 === 0 && ![1440, 2880, 10080].includes(minutes)
    ? t("edit.alertHours", { hours: minutes / 60 })
    : t("edit.alertMinutes", { minutes });
}
