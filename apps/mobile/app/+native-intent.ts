/**
 * EVERY LINK THE SYSTEM HANDS THE ROUTER PASSES HERE FIRST. A link on the switch's path is native's alone: the switch
 * module takes it up before the router is asked: a cold launch lands on the app's root, an app that already runs keeps
 * its page, and the link (its fragment holds the payload) never enters navigation state, history or a log. A widget
 * with nothing to show links to the door: that opens the app as its icon does, never the list of servers. Only the
 * sign-in sheet handles browser approval returns.
 */
import { captureWidgetLink } from "../src/calendar/opened";
import { isSwitchPath } from "../src/switch/link";

const SKIP_NAVIGATION = /^(?:[a-z][a-z0-9+.-]*:)?\/{0,3}(?:door|browser-approval)(?:[/?#]|$)/i;

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  const skip = SKIP_NAVIGATION.test(path) || captureWidgetLink(path, initial) || switchPathOf(path);
  if (skip) return initial ? "/" : "";
  return path;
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
