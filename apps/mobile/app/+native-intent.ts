/**
 * EVERY LINK THE SYSTEM HANDS THE ROUTER PASSES HERE FIRST. A link on the switch's path is native's alone: the switch
 * module takes it up before the router is asked, so the router is answered with the app's root and the link (its
 * fragment holds the payload) never enters navigation state, history or a log. A widget with nothing to show links to
 * the door: that opens the app as its icon does, never the list of servers. Every other link is left as it came.
 */
import { captureInitialWidgetLink, captureWidgetLink, hasCalendarWidgetLink, hasMailWidgetLink } from "../src/calendar/opened";
import { isSwitchPath } from "../src/switch/link";

const DOOR = /^(?:[a-z][a-z0-9+.-]*:)?\/{0,3}door(?:[/?#]|$)/i;
const CALENDAR_WIDGET = /^(?:ohcal|ohcal-preview):\/\/calendar-widget\//;
const MAIL_WIDGET = /^(?:ohmail|ohmail-preview):\/\/mail-widget\//;

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  // A saved launch URL can be older than the widget queue's pending destination: the root keeps the newer one.
  if (initial && ((CALENDAR_WIDGET.test(path) && hasCalendarWidgetLink()) || (MAIL_WIDGET.test(path) && hasMailWidgetLink()))) return "/";
  if (DOOR.test(path) || (initial ? captureInitialWidgetLink(path) : captureWidgetLink(path))) return initial ? "/" : "";
  return switchPathOf(path) ? "/" : path;
}

function switchPathOf(path: string): boolean {
  if (typeof path !== "string") return false;
  try {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(path)) return isSwitchPath(path);
    // The app's own schemes never carry the switch either: `ohmail://switch…` is dropped as the link is.
    const url = new URL(path);
    return isSwitchPath(url.pathname) || isSwitchPath(`/${url.host}`);
  } catch {
    return false;
  }
}
