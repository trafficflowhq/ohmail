/**
 * TRASH'S OWN READING COLUMN: its rows are not in the mirror, so the reader cannot draw them. A deleted letter stands
 * with Restore in its panel (where it goes is the row's record) and the read slot; a row of the mail server's Trash stands with its
 * text read on open and no verb at all. The letter is its plain text until the reader's own letter in place is here.
 */
import { useState, type ReactNode } from "react";
import { useTrashModel, type TrashLiveBodyPhase } from "@ohmail/app-logic/trash";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { RefusalLine } from "@ohmail/ui/base";
import { ActionPanel, BlankColumn, Message, MessageHead, ReadingHead, Sheet } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { useText } from "../text/index.js";
import { useRestoreBinding, useTrashKeys } from "./keys.js";

/** A live row's words, or why they are not here and the one press that helps. */
function liveWords(
  body: TrashLiveBodyPhase,
  t: ReturnType<typeof useText>,
  reload: () => void,
  askAgain: () => void,
): ReactNode {
  if (body.phase === "ready") return body.text;
  /* The server's last word on this letter: asking again would change nothing. One that left the folder leaves the list
     with the next read. */
  if (body.phase === "refused")
    return body.why === "gone" ? (
      <RefusalLine way={{ label: t("liveReload"), onPress: reload }}>{t("liveBodyGone")}</RefusalLine>
    ) : (
      <RefusalLine>{t("liveBodyLarge")}</RefusalLine>
    );
  /* A text that could not be read is said so, with the one way to ask for it again: one more read. */
  if (body.phase === "failed")
    return (
      <RefusalLine way={{ label: t("liveRetry"), onPress: askAgain }}>{t("liveBodyFailed")}</RefusalLine>
    );
  return t("liveBodyLoading");
}

export function TrashReading({ keysHere, plan, route }: PaneProps) {
  const model = useTrashModel();
  const t = useText("trash");
  /* The panel and its read slot say the reader's own words: Actions; Mark unread, Mark read. */
  const tr = useText("reader");
  const back =
    plan.device === "phone" && route.open !== null
      ? { word: t("title"), label: t("title"), onPress: () => model.open(null) }
      : undefined;
  const row = model.openRow;
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useRestoreBinding(true, t("restoreKey"), keysHere && row !== null ? () => model.restore(row) : undefined);
  useTrashKeys(keysHere, root, row === null ? null : { read: () => model.flipRead(row) });
  if (row !== null) {
    const who = displayAddressee(row.from.name, row.from.address);
    const unread = model.unreadOf(row);
    return (
      <Sheet
        kind="reading"
        back={back}
        label={row.subject}
        scroller={setRoot}
        head={<ReadingHead subject={row.subject} people={[]} />}
        foot={
          <ActionPanel
            label={tr("panel")}
            items={[
              {
                id: "restore",
                label: t("restore"),
                icon: "history",
                kind: "ink" as const,
                rank: 0,
                keyHint: "⇧⌫",
                onPress: () => model.restore(row),
              },
              {
                id: "read",
                label: tr(unread ? "verb.markRead" : "verb.markUnread"),
                icon: unread ? "read" : "unread",
                apart: true,
                rank: 0,
                keyHint: "u",
                widest: tr("verb.markUnread"),
                hotIcon: unread,
                onPress: () => model.flipRead(row),
              },
            ]}
          />
        }
      >
        <Message
          head={
            <MessageHead
              sender={{ name: who, address: row.from.address }}
              stamp={{
                when: row.date === null ? "" : model.stamp(row.date),
                full: false,
                title: row.date ?? "",
              }}
            />
          }
        >
          {row.snippet ?? ""}
        </Message>
      </Sheet>
    );
  }
  const live = model.openLive;
  if (live !== null) {
    const who = displayAddressee(live.from.name, live.from.address);
    return (
      <Sheet
        kind="reading"
        back={back}
        label={live.subject}
        head={<ReadingHead subject={live.subject} people={[]} />}
        foot={<ActionPanel label={t("title")} items={[{ note: t("liveReadOnly"), keep: true }]} />}
      >
        <Message
          head={
            <MessageHead
              staticMetadata
              sender={{ name: who, address: live.from.address }}
              stamp={{ when: live.date ? model.stamp(live.date) : "", full: false, title: live.date ?? "" }}
            />
          }
        >
          {liveWords(model.live.bodyFor(live), t, model.live.reload, () =>
            model.live.openBody(live, { retry: true }),
          )}
        </Message>
      </Sheet>
    );
  }
  const blank = <BlankColumn>{tr(model.gone ? "goneShort" : "blank.none")}</BlankColumn>;
  return back ? (
    <Sheet kind="reading" label={tr("pane")} back={back}>
      {blank}
    </Sheet>
  ) : (
    blank
  );
}
