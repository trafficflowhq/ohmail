"use client";

import { createContext, createElement, useContext } from "react";
import { Notice } from "@ohmail/ui/base";
import { mailboxErrorClass, useConnectionNotice } from "../frame/connection.js";
import { useManagedService } from "@ohmail/app-logic/doors/managed-service";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { connectionReason } from "@ohmail/app-logic/mail-state/connection-reason";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { hasLiveMailbox } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import { routeOf, useFrame } from "../frame/index.js";
import { NONE } from "../host/index.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";

/** The ladder's state, the network and the why, fed to the frame's connection slot. */
export function useMailConnectionReading() {
  const { host, commands } = useFrame();
  const t = useText("sync");
  const tm = useText("mailboxes");
  const managed = useManagedService();
  const online = useBrowserOnline();
  const { state: mail, freshness, mailboxes } = useMailState();
  const setupHref = useSetupHref();
  const locale = useLocale();
  const zone = useTimeZone();
  const { firstRun } = host.wires;
  const door = host.setup === NONE ? firstRun : host.setup;
  const follow = useStableCallback((href: string): void => {
    if (href.startsWith("#")) commands.go(routeOf(href));
    else if (door !== NONE && href === door.setupHref) door.resume?.();
  });
  return {
    mail,
    hasMailbox: hasLiveMailbox(mailboxes),
    online,
    setupHref,
    copyAsOf: freshness.asOf,
    follow,
    reason: connectionReason(mail, t, tm, managed, host.session.scope, { locale, zone }),
  };
}

/**
 * The account's connection information belongs with the mailbox rows in Settings. `onSignIn`: a refused password is
 * answered in the row's own form, which the press opens with the row. Absent where the page has no such form.
 * `openRows`: the rows that stand open above the pane — the notice yields only while the row it is about stands open.
 * `answerable`: the rows whose refused sign-in this page can answer, as the pane's own rows answer it — the notice's
 * press is named by them, Sign in again where one can, Details where none can.
 */
export function MailConnectionDetails({
  onSignIn,
  openRows,
  answerable,
}: {
  onSignIn?: (mailbox: string) => void;
  openRows?: ReadonlySet<string>;
  answerable?: ReadonlySet<string> | null;
} = {}) {
  const { host, commands } = useFrame();
  const read = useMailConnectionReading();
  const refused = read.mail?.key === "mailboxError" && mailboxErrorClass(read.mail) === "mailboxPassword";
  const details = useConnectionNotice(
    { ...read, host: null, session: host.session.state, desktopCopy: host.reads.copyAge !== NONE },
    {
      recover: host.session.recover,
      mailboxes: () => {
        const mailbox = read.mail?.mailboxId;
        if (refused && mailbox && answerable?.has(mailbox)) onSignIn?.(mailbox);
        commands.go({ place: "settings", sub: "mailboxes", words: mailbox ? { mailbox } : {} });
      },
      help: () => commands.go({ place: "settings", sub: "help" }),
      follow: read.follow,
      signsIn: onSignIn !== undefined && (answerable?.has(read.mail?.mailboxId ?? "") ?? false),
      ...(read.setupHref ? { connect: () => read.follow(read.setupHref!) } : {}),
    },
    read.reason,
    "mailboxes",
  );
  if (read.mail?.mailboxId && openRows?.has(read.mail.mailboxId)) return null;
  return (
    details &&
    createElement(Notice, {
      ...details,
      place: "bar",
      progress: details.kind === "firstSync",
    })
  );
}

/** Where "connect a mailbox" goes, as the boot duties answered it. Provided by `MailBoot` alone. */
export const SetupHrefContext = createContext<string | null | undefined>(undefined);

/** The one reader of where "connect a mailbox" goes. Throws where no boot duties stand above. */
export function useSetupHref(): string | null {
  const href = useContext(SetupHrefContext);
  if (href === undefined) throw new Error("useSetupHref: no boot duties stand above (SetupHrefContext)");
  return href;
}
