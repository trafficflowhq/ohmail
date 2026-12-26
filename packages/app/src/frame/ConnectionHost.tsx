import { useEffect, useState } from "react";
import { organizingNoticeKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import type { NoticeAct } from "@ohmail/ui/base";
import { NONE } from "../host/contract.js";
import { useText } from "../text/index.js";
import type { ConnectionFeed } from "./commands.js";
import { useConnectionNotice } from "./connection.js";
import type { FrameCommands, FrameHost } from "./contract.js";
import { useSignal, type Feed } from "./feeds.js";
import { noticeId, type NoticeStore } from "./notice-store.js";

const NO_MAILBOX_DISMISSAL = "noMailbox";
const NO_SIGNAL = { read: () => null, subscribe: () => () => undefined };

/** The connection, read off the host and today's views, said in the one slot. */
export function ConnectionHost({
  host,
  feed,
  notices,
  commands,
}: {
  host: FrameHost;
  feed: Feed<ConnectionFeed>;
  notices: NoticeStore;
  commands: FrameCommands;
}) {
  const t = useText("frame");
  const [hidden, setHidden] = useState<{ id: string; scope: string | null }>();
  const fed = useSignal(feed);
  const quiet = useSignal(host.signals.hostConnection === NONE ? NO_SIGNAL : host.signals.hostConnection);
  const setup = fed.setupHref;
  const notice = useConnectionNotice(
    {
      mail: fed.mail,
      online: fed.online,
      session: host.session.state,
      host: quiet,
      copyAsOf: fed.copyAsOf ?? null,
    },
    {
      recover: host.session.recover,
      mailboxes: () =>
        commands.go({
          place: "settings",
          sub: "mailboxes",
          words: fed.mail?.mailboxId ? { mailbox: fed.mail.mailboxId } : {},
        }),
      help: () => commands.go({ place: "settings", sub: "help" }),
      follow: fed.follow,
      signsIn: host.capabilities.mailboxes === "here",
      ...(setup !== null ? { connect: () => fed.follow(setup) } : {}),
    },
    fed.reason ?? null,
  );
  const id = notice ? noticeId(notice) : undefined;
  const scope = host.session.scope;
  const noMailbox = notice?.kind === "noMailbox";
  const { has, set: dismiss } = usePersistedIdSet(scope === null ? null : organizingNoticeKey(scope));
  useEffect(() => {
    if (fed.hasMailbox === true) dismiss(NO_MAILBOX_DISMISSAL, false);
  }, [fed.hasMailbox, dismiss]);
  useEffect(() => {
    setHidden((was) => {
      if (was?.scope !== scope) return undefined;
      if (was.id === "noMailbox" && fed.hasMailbox === true) return undefined;
      return id === undefined || was.id === id ? was : undefined;
    });
  }, [fed.hasMailbox, id, scope]);
  useEffect(() => {
    if (
      !notice ||
      id === undefined ||
      (hidden?.scope === scope && hidden.id === id) ||
      (noMailbox && (fed.hasMailbox === true || has(NO_MAILBOX_DISMISSAL)))
    ) {
      notices.post("connection", []);
      return;
    }
    const hide: NoticeAct = {
      label: t("notice.hide"),
      kind: "quiet",
      onPress: () => {
        if (noMailbox) dismiss(NO_MAILBOX_DISMISSAL, true);
        setHidden({ id, scope });
      },
    };
    const first = notice.acts?.[0];
    notices.post("connection", [{ ...notice, more: undefined, acts: first ? [first, hide] : [hide] }]);
  });
  return null;
}
