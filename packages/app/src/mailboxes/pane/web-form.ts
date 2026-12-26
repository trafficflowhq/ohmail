/** The way to a mailbox's form on the web, apart from the pane: Settings asks for it at every start. */
import { NONE, type HostContract } from "../../host/index.js";

/**
 * A mailbox's own form on the web, for a copy of a managed account, which changes no mailbox itself. Through the
 * sign-in page, which continues there at once where the browser is signed in.
 */
export function mailboxOnTheWeb(id: string): string {
  /* The page is added to the origin here: a packaged app names the origin alone, as its list of addresses says. */
  const page = new URL("/login", "https://ohmail.app");
  page.hash = `/settings/mailboxes?mailbox=${encodeURIComponent(id)}`;
  return page.href;
}

/** Whether this host's rows link there: a copy of a managed account, on a device that opens links. */
export function signInOnWebOf({ capabilities, device }: HostContract): typeof mailboxOnTheWeb | undefined {
  const copied = capabilities.service === "managed" && capabilities.mailboxes !== "here";
  return copied && device.openLink !== NONE ? mailboxOnTheWeb : undefined;
}
