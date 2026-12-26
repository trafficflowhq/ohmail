import { useContext, useMemo, useSyncExternalStore } from "react";
import { useMailState } from "@ohmail/app-logic/mail-state";
import {
  PULL_KEY,
  pullChecked,
  usePull,
  withPullAnswers,
  type PullBinding,
} from "@ohmail/app-logic/session/pull-new-mail";
import { syncMayRead } from "@ohmail/app-logic/session/sync-scheduler";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Button, Icon, MenuRule } from "@ohmail/ui/base";
import { SyncMeter } from "@ohmail/ui/sync-trigger";
import { NONE } from "../host/index.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { FrameContext, type FrameInner, useFrame } from "./commands.js";
import {
  mailboxActivity,
  type ActivityRow,
  loadingTotal,
  progress,
  useActivitySnapshot,
  useActivityTrigger,
  useCheckClock,
  useSyncNotice,
  type SyncNotice,
} from "./sync-activity.js";
import { SyncStatus } from "./SyncStatus.js";
import { ActivityCard, type ActivitySource } from "./ActivityCard.js";
import "./sync-activity.css";

type PhoneMenu = { menu?: ReturnType<typeof useActivityTrigger>; iconOnly?: boolean };

export function PhoneActivity(form: PhoneMenu) {
  const pull = usePull();
  const frame = useContext(FrameContext);
  return pull && frame ? <PhoneTrigger {...form} pull={pull} feed={frame.foot} /> : null;
}

function PhoneTrigger({ pull, feed, ...form }: PhoneMenu & { pull: PullBinding; feed: FrameInner["foot"] }) {
  const foot = useSyncExternalStore(feed.subscribe, feed.read, feed.read);
  return <MailActivity header {...form} pull={pull} syncing={foot?.pull?.syncing} />;
}

type MailProps = { pull: PullBinding; syncing?: boolean; header?: boolean };
export function SyncActivity(props: MailProps | { source: ActivitySource; header?: boolean }) {
  return "source" in props ? <SourceActivity {...props} /> : <MailActivity {...props} />;
}
function SourceActivity({ source, header = false }: { source: ActivitySource; header?: boolean }) {
  const control = useActivityTrigger();
  const run = () => {
    if (!source.disabled) source.run();
  };
  return (
    <ActivityCard
      control={control}
      header={header}
      run={run}
      triggerProps={{
        label: source.label,
        iconOnly: header,
        loading: false,
        busy: source.busy,
        syncing: source.moving,
        issue: source.issue,
        percent: null,
        counter: source.counter,
        action: { label: source.label, shortcut: PULL_KEY, run, disabled: source.disabled },
      }}
      footer={{ source, busy: source.busy, run }}
    >
      {control.open && source.details(control.close)}
    </ActivityCard>
  );
}

function MailActivity({ pull, syncing, header = false, menu, iconOnly }: MailProps & PhoneMenu) {
  const { host, plan } = useFrame();
  const sheet = header && (plan.device === "phone" || plan.pointer === "coarse");
  const { state, mailboxes, importOver, rosterFailed } = useMailState();
  const t = useText("sync");
  const local = useActivityTrigger();
  const control = menu ?? local;
  const { trigger, open, close } = control;
  const snapshot = useActivitySnapshot(host, open, trigger);
  const rows = withPullAnswers(snapshot?.rows ?? mailboxes ?? [], pull.checks);
  const notice = useSyncNotice(state, rows, rosterFailed && !snapshot);
  const canLoad = notice === null;
  const now = Date.now();
  const active = mailboxActivity(rows, importOver, canLoad, now);
  useCheckClock(active, open, now);
  const index = snapshot?.index;
  // A settled desktop copy may be catching up. A paused first import has no progress to animate.
  const catchingUp =
    notice === "staleCopy" &&
    syncing === true &&
    !active.some((row) => row.m.initialImportCompletedAt === null);
  const warning = catchingUp ? null : notice;
  const loadingRows = active.some((row) => row.loading);
  const total = canLoad ? loadingTotal(state, rows, loadingRows) : null;
  const loading = !!total || loadingRows;
  const percent = total ? progress(total.count, total.total) : null;
  const issue = !!active[0]?.issue;
  const target = pull.result?.mailboxId ?? pull.result?.waitingFor;
  const box = target ? rows.find((row) => row.id === target) : undefined;
  // The address and not the name: a mailbox's name is the person's own, as recipients see it.
  const name = box ? displayAddress(box.address) : undefined;
  const feedback = manualFeedback(pull, t, canLoad && !issue && !rosterFailed, name);
  const moving =
    !pull.result && !pull.arrived && (catchingUp || (canLoad && (pull.pulling || syncing || loading)));
  const current =
    state.settled &&
    !state.owed &&
    !moving &&
    index == null &&
    active.length > 0 &&
    active.every((row) => row.live);
  const label = useRailLabel(active, warning, loading, current);
  const format = useCountFormat();
  const counter =
    !feedback && !issue && total && percent !== null && total.total !== null
      ? t("loadedOf", { count: format(total.count), total: format(total.total) })
      : undefined;
  const run = () => {
    if (pull.pulling) return;
    close();
    pull.pull();
  };
  return (
    <ActivityCard
      control={control}
      header={header}
      fromMenu={!!menu}
      run={run}
      triggerProps={{
        label: feedback ?? (moving && !loading && !issue ? t("pulling") : label),
        checkingLabel: pull.pulling && !warning ? t("pullingShort") : undefined,
        counter,
        done: !!feedback && (!!pull.arrived || pull.result?.key === "pullCurrent"),
        loading: loading && !feedback && !issue,
        iconOnly,
        action: { label: t("pull"), shortcut: PULL_KEY, run, feedback },
        busy: pull.pulling,
        syncing: moving,
        issue: warning ? t(warning) : issue ? t("syncIssue") : undefined,
        percent: counter ? percent : null,
      }}
      footer={{
        failedBox: box?.status === "error" ? undefined : pull.result?.mailboxId,
        busy: pull.pulling,
        run: sheet && host.wires.mailboxes === NONE && host.reads.mailboxes === NONE ? run : pull.pull,
      }}
    >
      {total || active.length || index != null || warning || feedback ? (
        <>
          <SyncDetails
            pull={pull}
            active={active}
            total={total}
            index={index}
            percent={percent}
            notice={warning}
            feedback={feedback}
            snapshot={snapshot}
            close={close}
          />
          <MenuRule />
        </>
      ) : null}
    </ActivityCard>
  );
}

function useCountFormat() {
  const locale = useLocale();
  return useMemo(() => new Intl.NumberFormat(locale).format, [locale]);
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

function useRailLabel(rows: ActivityRow[], notice: SyncNotice, loading: boolean, current: boolean) {
  const t = useText("sync");
  const box = useText("mailboxes");
  if (notice === "signedOutHere") return t("signedOutLabel");
  if (notice === "staleCopy") return t("staleLabel");
  if (notice === "checksDelayed") return t("delayed");
  if (notice === "statusUnavailable") return box("status_error");
  if (notice) return t(notice);
  const problems = rows.filter((row) => row.issue);
  const count = problems.length;
  if (count) {
    const total = rows.length;
    if (problems.every((row) => row.issue === "waitingSignIn"))
      return count === total ? t("signInLabel") : t("needSignInCount", { count });
    if (
      problems.every(
        ({ issue }) =>
          issue === "timedOut" || issue === "serverUnavailable" || issue === "certificateRefused",
      )
    )
      return count === total ? t("unreachableLabel") : t("unreachableCount", { count, total });
    return count === total ? box("status_error") : t("affectedCount", { count, total });
  }
  if (loading) return t("loadingMail");
  return current ? box("upToDate") : t("pull");
}

interface SyncDetailsProps {
  pull: PullBinding;
  active: ActivityRow[];
  notice: SyncNotice;
  feedback?: string;
  snapshot: ReturnType<typeof useActivitySnapshot>;
  total: ReturnType<typeof loadingTotal>;
  index: number | null | undefined;
  percent: number | null;
  close: () => void;
}

function SyncDetails({
  pull,
  active,
  total,
  index,
  percent,
  notice,
  feedback,
  snapshot,
  close,
}: SyncDetailsProps) {
  const t = useText("sync");
  const { mailboxes } = useMailState();
  const format = useCountFormat();
  const numbers = (count: number, total?: number | null) =>
    total != null && Number.isSafeInteger(total) && total > count
      ? t("loadedOf", { count: format(count), total: format(total) })
      : t("loadedSoFar", { count: format(count) });
  return (
    <div className="sync-details">
      {notice ? (
        <strong className="sync-issue">{t(notice)}</strong>
      ) : feedback ? (
        <strong className="sync-feedback" title={feedback}>
          {feedback}
        </strong>
      ) : null}
      {total ? (
        <div className={active.some((row) => row.loading) ? "sync-total sync-summary" : "sync-total"}>
          {percent !== null && total.total !== null ? (
            <>
              <span className="sync-overall">
                {total.total === 1
                  ? t("loadedOf", { count: format(total.count), total: format(total.total) })
                  : t("importingOf", { count: total.count, total: total.total })}
              </span>
              {total.counting > 0 ? (
                <>
                  {" "}
                  <span className="sync-counting">
                    {"· "}
                    {t("mailboxesCounting", { count: total.counting })}
                  </span>
                </>
              ) : (
                <span>{Math.floor(percent)}%</span>
              )}
              <SyncMeter overall percent={percent} />
            </>
          ) : (
            <>
              <span>{total.count > 0 ? t("importingCount", { count: total.count }) : t("loadingMail")}</span>
              <SyncMeter percent={null} />
            </>
          )}
        </div>
      ) : null}
      {active.map((row) => {
        const { m, issue, loading, percent, due } = row;
        const check = pull.checks?.get(m.id);
        const checked = check && pullChecked(m, check.since);
        const prior = mailboxes?.find((item) => item.id === m.id);
        const pending = check && !check.answer && !checked;
        const waiting = pull.pulling && (!pull.checks || pending);
        const unanswered = pending && !pull.pulling;
        const confirmed = checked && !issue && (!check.answer || !prior || !pullChecked(prior, check.since));
        return (
          <div className="sync-entry sync-line" key={m.id}>
            <b className="sync-name" dir="ltr" title={m.address}>
              {m.address}
            </b>
            {(issue || unanswered) && !waiting ? (
              <Problem
                row={row}
                snapshot={snapshot}
                close={close}
                manualRetry={check ? (pull.retry ?? pull.pull) : undefined}
              />
            ) : !waiting && loading ? (
              <span className="sync-download" title={t("loadingMail")}>
                <SyncMeter compact percent={percent} />
                {m.messageCount !== undefined &&
                Number.isSafeInteger(m.messageCount) &&
                m.messageCount >= 0 ? (
                  <span className={percent === null ? "oh-vh" : undefined}>
                    {numbers(m.messageCount, m.hostedMessageCount)}
                  </span>
                ) : null}
              </span>
            ) : !waiting && !confirmed && due > 0 ? (
              <span className="sync-kind">{t("filingNow", { count: format(due) })}</span>
            ) : (
              <SyncStatus row={row} waiting={!!waiting} confirmed={!!confirmed} />
            )}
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

function Problem({
  manualRetry,
  row,
  snapshot,
  close,
}: {
  manualRetry?: () => void;
  row: ActivityRow;
  snapshot: ReturnType<typeof useActivitySnapshot>;
  close: () => void;
}) {
  const { commands, host, report } = useFrame();
  const { refresh } = useMailState();
  const t = useText("sync");
  const box = useText("mailboxes");
  const wire = host.wires.mailboxes;
  const auth = row.issue === "waitingSignIn";
  // A row retry needs a verified id. An account pull takes no id.
  const retry = snapshot?.rows.find((item) => item.id === row.m.id);
  const press = () => {
    if (!syncMayRead(host.engine)) return;
    if (auth) {
      close();
      commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: row.m.id } });
    } else if (manualRetry) {
      manualRetry();
    } else if (retry && wire !== NONE) {
      close();
      void wire.resync(retry.id).then((answer) => {
        if (!syncMayRead(host.engine)) return;
        if (answer.ok) void refresh();
        report(answer.ok ? box("syncQueued") : t("checkFailed"));
      });
    }
  };
  if (!row.issue) {
    return (
      <span className="sync-kind">
        {t("notChecked")}
        <Button
          kind="inline"
          icon="pull"
          label={box("tryAgain")}
          disabled={!!retry?.erasure}
          onPress={press}
        />
      </span>
    );
  }
  return (
    <div className="sync-line sync-issue">
      <span className="sync-warning" role="img" aria-label={t(row.issue)} tabIndex={0}>
        <Icon name="warn" size={16} />
        <span className="sync-reason">{t(row.issue)}</span>
      </span>
      <Button
        kind="inline"
        disabled={!auth && (!!retry?.erasure || (!manualRetry && (!retry || wire === NONE)))}
        onPress={press}
      >
        {auth ? t("signInAction") : box("tryAgain")}
      </Button>
    </div>
  );
}
