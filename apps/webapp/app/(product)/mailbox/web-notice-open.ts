import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { calendarNoticeFragment, fragmentOf } from "@ohmail/app/frame";
import type { FrameSupplies } from "@ohmail/app/host";
import { noticeIdOf } from "@ohmail/client-engine";

/** Open an event that the calendar still serves to this window. */
export function openCalendarNotice(
  address: FrameSupplies["address"], port: CalendarPort, id: string, zone: string, startMs?: number,
): boolean {
  const destination = calendarNoticeFragment(port, id, zone, startMs);
  if (destination === null) return false;
  address.write(destination, "push");
  return true;
}

export function openMailNotice(
  address: FrameSupplies["address"], letter: string | undefined, hasLetter: (id: string) => boolean,
): boolean {
  const id = noticeIdOf(letter);
  const open = id !== null && hasLetter(id) ? id : null;
  address.write(fragmentOf({ place: "ohbox", sub: null, open, words: {}, stage: null }), "push");
  return true;
}
