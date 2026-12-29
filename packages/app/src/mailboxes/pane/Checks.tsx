import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@ohmail/ui/base";
import { SettingLine, SettingNote } from "@ohmail/ui/mail";
import { placeOfFolder } from "@ohmail/app-logic/reader";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { FILING_REFUSAL_REASONS } from "@ohmail/app-logic/mail-state/mail-state";
import { filingWaits } from "@ohmail/app-logic/mailboxes/pane/filings";
import { selfCheckPressSentence, selfCheckWaiting } from "@ohmail/app-logic/mailboxes/pane/self-check";
import { useFilings, useSelfChecks } from "@ohmail/app-logic/mailboxes/pane/use-checks";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";
import { useText } from "../../text/index.js";
import type { RowProps } from "./Row.js";
import { useStamps } from "./say.js";

/**
 * AN OPENED MAILBOX'S PRESSES, one row under a rule: what is done with it at the left, its removal apart at the far
 * end (alone under a second rule on a phone). Nothing to press, nothing drawn.
 */
export function RowActs({
  children,
  remove,
}: {
  readonly children?: ReactNode;
  readonly remove: ReactNode;
}): ReactNode {
  const some = Children.toArray(children).length > 0;
  if (!some && remove === null) return null;
  return (
    <div className="mbx-acts">
      {some ? <span className="mbx-acts-do">{children}</span> : null}
      {remove !== null ? <span className="mbx-acts-remove">{remove}</span> : null}
    </div>
  );
}

/**
 * The check against the mail server: its last answer among the details once it has run, its press first in the row of
 * presses, and one sentence back; and the filings that wait, with their two presses.
 */
export function Checks(
  props: RowProps & { readonly edit: ReactNode; readonly remove: ReactNode },
): ReactNode {
  const { m, model } = props;
  const t = useText("mailboxes");
  const checks = useSelfChecks(model.wire.selfCheck);
  const press = checks.press(m.id);
  const stamps = useStamps();
  const waiting = selfCheckWaiting(m);
  const report = selfCheckPressSentence((key, values) => t(key, values), press);
  const helpers =
    press.k === "read"
      ? press.check.folders.map(({ folder }) => folder).filter((name) => /^Folders([/.])ohmail\1/.test(name))
      : [];
  const settled = press.k === "read" && report === t("selfCheckInStep");
  const time = settled && press.check.checkedAt ? stamps.when(press.check.checkedAt, model.list.now) : "";
  const value =
    press.k === "busy"
      ? t("checkBusy")
      : settled
        ? time
          ? t("checkInStepAt", { time })
          : t("checkInStep")
        : undefined;
  const sentence = settled
    ? waiting > 0
      ? t("selfCheckWaiting", { count: waiting })
      : null
    : press.k === "rest"
      ? t("checkFreshView")
      : selfCheckPressSentence((key, values) => t(key, values), press, waiting);
  // The spoken word travels in one region that never leaves: the untimed report while it answers, even with no note.
  const spoken = press.k === "busy" || settled ? `${press.k === "busy" ? value : report} ` : null;
  return (
    <>
      {value !== undefined ? <SettingLine label={t("lastServerCheck")} value={value} valueStatus /> : null}
      <div role="status" className={sentence === null ? "oh-vh" : undefined}>
        {spoken === null ? null : <span className="oh-vh">{spoken}</span>}
        {sentence === null ? null : <SettingNote>{sentence}</SettingNote>}
      </div>
      {helpers.length > 0 ? (
        <SettingNote>
          {t("selfCheckOrganizerFolders", {
            folders: helpers.join(", "),
            settings: helpers[0]!.replace(/[^/.]+$/, "_meta"),
          })}
        </SettingNote>
      ) : null}
      <RowActs remove={props.remove}>
        <Button kind="two" size="s" disabled={press.k === "busy"} onPress={() => checks.run(m.id)}>
          {t("checkServer")}
        </Button>
        {props.edit}
      </RowActs>
    </>
  );
}

export function WaitingFilings(props: RowProps): ReactNode {
  const { m, model } = props;
  // A block shown in this visit stays to say what its press did, after its filings have cleared.
  const waits = filingWaits(m);
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (waits) setKept(true);
  }, [waits]);
  return model.wire.filings !== NONE && (waits || kept) ? <Filings {...props} /> : null;
}

function Filings(props: RowProps): ReactNode {
  const { m, model } = props;
  const t = useText("mailboxFilings");
  const sync = useText("sync");
  const place = useText("place");
  const stamps = useStamps();
  const filings = useFilings(model.wire.filings, m, model.refreshMailState);
  const f = m.filing;
  const { route } = useFrame();
  const followed = route.place === "settings" && route.sub === "mailboxes" && route.words.mailbox === m.id;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const target = heading.current;
    if (!followed || target === null || target.ownerDocument.activeElement === target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "start" });
  }, [followed]);
  const folderName = (folder: string): string => {
    const view = placeOfFolder(folder);
    return view !== null && place.has(view) ? place(view) : folder;
  };
  const reasonWords = (r: string | null): string => {
    const known =
      r !== null && (FILING_REFUSAL_REASONS as readonly string[]).includes(r)
        ? r
        : r === null
          ? "none"
          : "unknown";
    return sync(`filingReason_${known}`);
  };
  return (
    <>
      <h3 className="oh-text mbx-filings-title" ref={heading} tabIndex={-1}>
        {t("title", { mailbox: displayAddress(m.address) })}
      </h3>
      {filings.read.k === "unread" && f ? (
        <SettingNote>{t("unread", { count: f.due + f.deferred })}</SettingNote>
      ) : null}
      {filings.read.k === "read"
        ? filings.read.groups.map((g) => {
            const reasons =
              g.reasons.length === 1
                ? reasonWords(g.reasons[0]!.reason)
                : g.reasons
                    .map((r) => t("reasonCounted", { reason: reasonWords(r.reason), count: r.count }))
                    .join(", ");
            const lines = [
              t("why", { reasons }),
              g.nextAttemptAt ? t("next", { at: stamps.when(g.nextAttemptAt, model.list.now) }) : null,
              g.at ? t("at", { count: g.count, at: folderName(g.at) }) : null,
              g.deletes > 0
                ? t(g.deletes >= g.count ? "deletesAll" : "deletesSome", { count: g.deletes })
                : null,
            ].filter((x): x is string => x !== null);
            const folder = folderName(g.folder);
            return (
              <div
                key={g.folder}
                className="mbx-filing-group"
                role="group"
                aria-label={`${t("waiting")} · ${folder}`}
              >
                <SettingLine
                  label={t("group", {
                    count: g.count,
                    folder,
                    since: g.since ? stamps.when(g.since, model.list.now) : "—",
                  })}
                >
                  <Button
                    kind="quiet"
                    size="s"
                    label={`${t("retry")} · ${folder}`}
                    disabled={filings.busy}
                    onPress={() => filings.retry(g.folder)}
                  >
                    {t("retry")}
                  </Button>
                  {g.count > g.deletes ? (
                    <Button
                      kind="quiet"
                      size="s"
                      label={`${t("leave")} · ${folder}`}
                      disabled={filings.busy || g.through === null}
                      onPress={() => g.through !== null && filings.leave(g.folder, g.through)}
                    >
                      {t("leave")}
                    </Button>
                  ) : null}
                </SettingLine>
                <SettingNote>{lines.join(" ")}</SettingNote>
              </div>
            );
          })
        : null}
      {filings.note !== null ? (
        <div role="status">
          <SettingNote>
            {filings.note.k === "retried" || filings.note.k === "left"
              ? t(filings.note.k, { count: filings.note.count })
              : t(filings.note.k)}
          </SettingNote>
        </div>
      ) : null}
    </>
  );
}
