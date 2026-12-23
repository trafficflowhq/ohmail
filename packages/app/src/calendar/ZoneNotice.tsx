import { RefusalLine } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import type { CalendarEventView } from "./view.js";

/**
 * Said wherever events are drawn at the time written in them, because nobody knows their time zone, and wherever one
 * is not drawn because its zone is still being worked out. A list that holds only what it draws hands in how many it
 * does not (`pending`), and no events where the view beside it says the first already.
 */
export function ZoneNotice({
  events,
  pending = events.filter((event) => event.zonePending).length,
}: {
  events: readonly CalendarEventView[];
  pending?: number;
}) {
  const t = useText("calendar");
  // A list names an event of several days on each of them.
  const written = new Set(events.filter((event) => event.zoneUnknown).map((event) => event.id)).size;
  return (
    <>
      {written > 0 && <RefusalLine>{t("zoneUnknown", { count: written })}</RefusalLine>}
      {pending > 0 && <RefusalLine>{t("zonePending", { count: pending })}</RefusalLine>}
    </>
  );
}
