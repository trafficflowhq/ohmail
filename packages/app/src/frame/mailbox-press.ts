import type { NoticeAct } from "@ohmail/ui/base";
import type { MailState } from "@ohmail/app-logic/mail-state/mail-state";
import type { Text } from "../text/index.js";
import type { ConnectionActs, ConnectionKind } from "./connection.js";
import type { FrameNotice, RouteTarget } from "./contract.js";
import { routeOf } from "./route.js";

export function mailboxSettingsRoute(mailbox: string | undefined): RouteTarget {
  return { place: "settings", sub: "mailboxes", words: mailbox ? { mailbox } : {} };
}

type MailboxKind = "mailServerDown" | "mailboxPassword" | "mailboxSync";

/** More than one mailbox has to be signed in to again: the notice says how many and names none. */
export const severalSignIns = (kind: MailboxKind, mail: Pick<MailState, "refusedSignIns">): boolean =>
  kind === "mailboxPassword" && (mail.refusedSignIns ?? 0) > 1;

/** What the notice of a failing mailbox is called. Its id moves with what blocks the mailbox — a hidden one
 * returns when the reason changes, and stays hidden while the minutes of one reason grow. */
export function mailboxNotice(
  kind: MailboxKind,
  mail: Pick<MailState, "key" | "mailboxId" | "address" | "reason" | "refusedSignIns">,
  t: Text,
): FrameNotice {
  if (severalSignIns(kind, mail)) {
    const count = mail.refusedSignIns!;
    return {
      kind,
      id: `${mail.mailboxId}+${count}`,
      title: t(`connection.${kind}.many`, { count }),
      hot: true,
    };
  }
  const key = mail.address ? "named" : "title";
  return {
    kind,
    id:
      kind === "mailboxSync" &&
      mail.key === "blocked" &&
      mail.mailboxId !== undefined &&
      mail.reason !== undefined
        ? JSON.stringify([mail.mailboxId, mail.reason])
        : mail.mailboxId,
    title: t(`connection.${kind}.${key}`, mail.address ? { address: mail.address } : undefined),
    hot: true,
  };
}

/**
 * The press of a connection notice that leads to the mailbox it is about. A refused sign-in is answered in the form
 * that opens with the mailbox's row, where this device has one (`signsIn`), and the press says so. Otherwise it opens
 * Mailboxes; on that page itself (`onPage`) the mailbox's own row, and with no row to open there is no press, for it
 * would lead to the page it stands on.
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
  const again = kind === "mailboxPassword" && acts.signsIn === true;
  if (!onPage)
    return {
      label: again ? tm("signInAgainAction") : t("connection.act.mailboxes"),
      onPress: follow !== null && !mailbox ? follow : acts.mailboxes,
    };
  const label = tm(again ? "signInAgainAction" : "details");
  if (href !== null && follow !== null && routeOf(href).words.mailbox) return { label, onPress: follow };
  return mailbox ? { label, onPress: acts.mailboxes } : null;
}
