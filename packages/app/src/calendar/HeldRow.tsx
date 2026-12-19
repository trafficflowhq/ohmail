import type { ComponentProps } from "react";
import { AgendaRow } from "@ohmail/ui/calendar";
import { useCalendarHold } from "./row-stop.js";

/** Rows with a calendar menu open it. A suggestion or invitation opens its own actions. */
export function HeldRow({
  eventId,
  day,
  ...row
}: ComponentProps<typeof AgendaRow> & { eventId?: string; day?: string }) {
  const hold = useCalendarHold(eventId, day, row.onOpen);
  return <AgendaRow {...row} hold={hold} />;
}
