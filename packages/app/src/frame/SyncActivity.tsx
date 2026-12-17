import { type KeyboardEvent, useContext, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { PULL_KEY, usePull, type PullBinding } from "@ohmail/app-logic/session/pull-new-mail";
import { Button, Menu, MenuItem, MenuRule, cssRect, type Point } from "@ohmail/ui/base";
import { SyncTrigger, SyncMeter } from "@ohmail/ui/sync-trigger";
import { useLocale, useText, type Text } from "../text/index.js";
import { FrameContext, type FrameInner, useFrame } from "./commands.js";
import {
  activeMailboxes,
  loadingTotal,
  progress,
  useActivitySnapshot,
  useCanLoadMail,
} from "./sync-activity.js";
import "./sync-activity.css";

export function PhoneActivity() {
  const pull = usePull();
  const frame = useContext(FrameContext);
  return pull && frame ? <PhoneTrigger pull={pull} feed={frame.foot} /> : null;
}

function PhoneTrigger({ pull, feed }: { pull: PullBinding; feed: FrameInner["foot"] }) {
  const foot = useSyncExternalStore(feed.subscribe, feed.read, feed.read);
  return <SyncActivity header pull={pull} syncing={foot?.pull?.syncing} />;
}

export function SyncActivity({
  pull,
  syncing,
  header = false,
}: {
  pull: PullBinding;
  syncing?: boolean;
  header?: boolean;
}) {
  const { host, plan, commands } = useFrame();
  const rail = useText("rail");
  const sheet = header && (plan.device === "phone" || plan.pointer === "coarse");
  const { state, mailboxes, importOver, rosterFailed } = useMailState();
  const t = useText("sync");
  const trigger = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<Point | null>(null);
  const open = at !== null;
  const snapshot = useActivitySnapshot(host, open, trigger);
  const rows = snapshot?.rows ?? (rosterFailed ? [] : (mailboxes ?? []));
  const canLoad = useCanLoadMail(state);
  const active = activeMailboxes(rows, importOver, canLoad);
  const index = snapshot?.index;
  const issue = active.some((row) => row.issue);
  const loadingRows = active.some((row) => row.loading);
  const total = !canLoad || rosterFailed ? null : loadingTotal(state, rows, loadingRows);
  const loading = !!total || loadingRows;
  const percent = total ? progress(total.count, total.total) : null;
  const result = pull.result;
  const target = result?.mailboxId ?? result?.waitingFor;
  const box = target ? rows.find((row) => row.id === target) : undefined;
  const name = box?.displayName?.trim() || box?.address;
  // An unreachable mailbox may still be connected and have no issue row.
  // Keep the rail button available for another pull in either case.
  const failedBox =
    result?.mailboxId && !active.some(({ m, issue }) => issue && m.id === result.mailboxId)
      ? result.mailboxId
      : undefined;
  const feedback = manualFeedback(pull, t, canLoad && !issue && !rosterFailed, name);
  const label = feedback ?? t(loading ? "loadingMail" : "pull");
  // Only a settled desktop copy can be catching up while first-import progress is withheld.
  const catchingUp =
    state.key === "stale" &&
    syncing === true &&
    !rows.some((row) => row.status !== "disabled" && row.initialImportCompletedAt === null);
  const moving =
    !result && !pull.arrived && (catchingUp || (canLoad && (pull.pulling || syncing || loading)));
  const close = () => setAt(null);
  const toggle = () => {
    if (!trigger.current || open) {
      close();
      return;
    }
    const rect = cssRect(trigger.current);
    setAt({ x: rect.right + 16, y: rect.bottom });
  };
  const run = () => {
    if (pull.pulling) return;
    close();
    pull.pull();
  };
  return (
    <>
      <SyncTrigger
        trigger={trigger}
        phone={header}
        label={label}
        title={t("activity")}
        loading={loading}
        action={{ label: t("pull"), shortcut: PULL_KEY, run, feedback }}
        busy={pull.pulling}
        syncing={moving}
        issue={issue ? t("syncIssue") : undefined}
        percent={feedback ? null : percent}
        open={open}
        toggle={toggle}
      />
      <Menu
        open={open}
        portal
        kind="card"
        anchor={sheet ? undefined : header ? trigger : (at ?? undefined)}
        right={header}
        up={!header}
        returnFocus={trigger}
        onClose={close}
        label={t("activity")}
        onKey={(event) => pullShortcut(event, run)}
      >
        {total || active.length || index != null ? (
          <>
            <SyncDetails active={active} total={total} index={index} percent={percent} close={close} />
            <MenuRule />
          </>
        ) : header || failedBox ? null : (
          <div className="sync-details">{moving ? t("pulling") : t("noActivity")}</div>
        )}
        {failedBox ? (
          <MenuItem
            onPress={() => {
              close();
              commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: failedBox } });
            }}
          >
            {rail("mailboxes")}
          </MenuItem>
        ) : null}
        <MenuItem
          icon="pull"
          shortcut={PULL_KEY}
          keyHint={sheet ? undefined : PULL_KEY}
          disabled={pull.pulling}
          onPress={run}
        >
          {t("pull")}
        </MenuItem>
      </Menu>
    </>
  );
}

function pullShortcut(event: KeyboardEvent<HTMLDivElement>, run: () => void) {
  if (
    event.key !== PULL_KEY ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.nativeEvent.isComposing
  )
    return false;
  event.preventDefault();
  if (!event.repeat) run();
  return true;
}

function manualFeedback(pull: PullBinding, t: Text, canConfirm: boolean, name?: string | null) {
  if (pull.pulling) return pull.checking ? t("pullChecking", { count: pull.checking }) : t("pulling");
  if (pull.arrived) return t("pullArrived", { count: pull.arrived });
  if (name) return t(pull.result?.mailboxId ? "pullFailedFor" : "pullWaitingFor", { name });
  if (pull.result?.key === "pullFailed" || pull.result?.mailboxId) return t("pullFailed");
  if (pull.result?.key === "pullPaused") return t("pullPaused");
  if (pull.result?.key === "pullPending") return t("pullPending");
  if (canConfirm && pull.result?.key === "pullCurrent") return t("pullCurrent");
  return undefined;
}

function SyncDetails({
  active,
  total,
  index,
  percent,
  close,
}: {
  active: ReturnType<typeof activeMailboxes>;
  total: ReturnType<typeof loadingTotal>;
  index: number | null | undefined;
  percent: number | null;
  close: () => void;
}) {
  const { commands } = useFrame();
  const t = useText("sync");
  const help = useText("help");
  const box = useText("mailboxes");
  const rail = useText("rail");
  const locale = useLocale();
  const format = useMemo(() => new Intl.NumberFormat(locale).format, [locale]);
  const numbers = (count: number, total?: number | null) =>
    total != null && total > count
      ? t("loadedOf", { count: format(count), total: format(total) })
      : t("loadedSoFar", { count: format(count) });
  return (
    <div className="sync-details">
      {total ? (
        <div className="sync-total">
          <div className="sync-line">
            <strong className="sync-heading">{t("loadingMail")}</strong>
            {percent !== null && total.total !== null ? (
              <span>
                {t("importingOf", { count: total.count, total: total.total })}
                {total.counting > 0 ? (
                  <>
                    {" "}
                    <span className="sync-counting">
                      {"· "}
                      {t("mailboxesCounting", { count: total.counting })}
                    </span>
                  </>
                ) : null}
              </span>
            ) : total.count > 0 ? (
              <span>{t("importingCount", { count: total.count })}</span>
            ) : null}
          </div>
          {percent !== null ? <SyncMeter overall percent={percent} /> : null}
        </div>
      ) : null}
      {active.map(({ m, issue, loading, percent, due }) => {
        const auth = m.errorCode === "auth" || m.errorCode === "imap_auth";
        const name = m.displayName?.trim() || m.address;
        return (
          <div className="sync-entry" key={m.id}>
            <div className="sync-line">
              <b className="sync-name" title={m.address}>
                {name}
              </b>
              {loading ? <span className="sync-kind">{t("loadingMail")}</span> : null}
              {due > 0 ? <span className="sync-kind">{t("filingNow", { count: format(due) })}</span> : null}
            </div>
            {issue ? (
              <div className="sync-line sync-issue">
                <span>{help(auth ? "sync_auth" : "sync_sync")}</span>
                <Button
                  size="s"
                  onPress={() => {
                    close();
                    commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: m.id } });
                  }}
                >
                  {auth ? box("signInAgainAction") : rail("mailboxes")}
                </Button>
              </div>
            ) : loading && m.messageCount !== undefined ? (
              <div className="sync-line">
                {percent !== null ? <SyncMeter percent={percent} /> : null}
                <span>{numbers(m.messageCount, m.hostedMessageCount)}</span>
              </div>
            ) : null}
          </div>
        );
      })}
      {index != null ? (
        <div className="sync-line">
          <span>{t("indexingNow", { percent: index })}</span>
          <SyncMeter percent={index} />
        </div>
      ) : null}
    </div>
  );
}
