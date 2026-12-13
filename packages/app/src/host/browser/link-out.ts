/**
 * A BROWSER SHELL'S WAY TO AN ADDRESS THE APP ITSELF MAKES: what it hands the frame as `device.openLink`. A new tab,
 * with no way back to the page that opened it and no referrer sent. It is called inside the person's own press: a
 * browser opens a tab only then, and in the desktop's window the same call is the new-window request its shell opens
 * in the person's own browser, on a press alone.
 */
import { openInBrowser } from "@ohmail/app-logic/session/open-external";

export function browserLinkOut(win: Window): (href: string) => void {
  return (href) => {
    openInBrowser(win, href);
  };
}
