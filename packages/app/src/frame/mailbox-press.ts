import type { NoticeAct } from "@ohmail/ui/base";
import type { Text } from "../text/index.js";
import type { ConnectionActs, ConnectionKind } from "./connection.js";
import { routeOf } from "./route.js";

/**
 * The press of a connection notice that leads to the mailbox it is about. In the frame it opens Mailboxes. On that
 * page itself (`onPage`) it opens the mailbox's own row, with the form that answers a refused password where the page
 * has one (`signsIn`); with no row to open there is none, for it would lead to the page it stands on.
 */
export function mailboxPress(
  onPage: boolean,
  kind: ConnectionKind,
  mailbox: string | undefined,
  href: string | null,
  acts: Pick<ConnectionActs, "mailboxes" | "follow" | "signsIn">,
  t: Text,
  tm: Text,
): NoticeAct | null {
  const follow = href === null ? null : () => acts.follow(href);
  if (!onPage)
    return {
      label: t("connection.act.mailboxes"),
      onPress: follow !== null && !mailbox ? follow : acts.mailboxes,
    };
  const label = tm(kind === "mailboxPassword" && acts.signsIn ? "signInAgainAction" : "details");
  if (href !== null && follow !== null && routeOf(href).words.mailbox) return { label, onPress: follow };
  return mailbox ? { label, onPress: acts.mailboxes } : null;
}
