import type { Ref } from "react";
import { ActivityLine, Button, Icon } from "../../base/index.js";
import { RailEntry } from "./RailEntry.js";
import "./sync-trigger.css";

export function SyncMeter({
  percent,
  overall,
  compact,
}: {
  percent: number | null;
  overall?: boolean;
  compact?: boolean;
}) {
  if (percent === null)
    return (
      <span className="oh-sync-track" data-compact={compact ? "" : undefined}>
        <ActivityLine />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className="oh-sync-meter"
      data-overall={overall ? "" : undefined}
      data-compact={compact ? "" : undefined}
    >
      <span className="oh-sync-fill" style={{ transform: `scaleX(${percent / 100})` }} />
    </span>
  );
}

function sayOnce(parts: (string | undefined)[]): string {
  return [...new Set(parts.filter(Boolean))].join(" · ");
}

/** The rail pulls directly. The adjacent chevron and the phone header open activity. */
export function SyncTrigger({
  trigger,
  action,
  phone,
  iconOnly,
  label,
  title,
  loading,
  busy,
  syncing,
  issue,
  percent,
  checkingLabel,
  counter,
  done,
  open,
  toggle,
}: {
  trigger: Ref<HTMLButtonElement>;
  action: { label: string; shortcut: string; run: () => void; feedback?: string; disabled?: boolean };
  phone: boolean;
  iconOnly?: boolean;
  label: string;
  title: string;
  loading: boolean;
  busy: boolean;
  syncing: boolean;
  issue?: string;
  percent: number | null;
  checkingLabel?: string;
  counter?: string;
  done?: boolean;
  open: boolean;
  toggle: () => void;
}) {
  const badge = issue ? <span className="oh-sync-problem" aria-hidden="true" /> : null;
  const progress = !!checkingLabel || (!issue && (syncing || busy || loading));
  const hint = issue
    ? sayOnce([label, issue])
    : counter && percent !== null
      ? `${label} · ${counter} · ${Math.floor(percent)}%`
      : label;
  // With an issue, say the label unless it only repeats the button name or the feedback; a label can name a condition without a count.
  const reachParts = [
    issue && label !== action.label && label !== action.feedback ? label : "",
    issue,
    percent === null ? counter : "",
  ];
  const reachDetail = sayOnce(reachParts) || undefined;
  // While loading, the count stays in the description even under an issue; the share only without one.
  const liveParts = [
    label,
    issue ?? "",
    counter ?? "",
    !issue && counter && percent !== null ? `${Math.floor(percent)}%` : "",
  ];
  const liveDetail = sayOnce(liveParts) || undefined;
  return (
    <div
      className={phone ? "oh-railfoot-tools oh-sync-phone" : "oh-railfoot-tools oh-sync-rail"}
      data-progress={progress ? "" : undefined}
      data-loading={loading ? "" : undefined}
    >
      <RailEntry
        kind="tool"
        icon={issue && !checkingLabel ? "warn" : loading ? "download" : "pull"}
        sign={done ? <Icon name="check" size={20} className="oh-sync-tick" /> : undefined}
        wrapLabel
        label={action.label}
        iconOnly={iconOnly}
        shortcut={action.disabled ? undefined : action.shortcut}
        keyHint={action.disabled ? undefined : action.shortcut}
        busy={busy}
        disabled={action.disabled}
        syncing={progress}
        title={hint}
        onPress={action.run}
        status={{
          description: checkingLabel || loading ? liveDetail : reachDetail,
          mark: (
            <>
              {badge}
              {progress ? <SyncMeter overall percent={percent} /> : null}
            </>
          ),
        }}
      >
        {checkingLabel ?? counter ?? label}
      </RailEntry>
      <Button
        ref={trigger}
        kind="quiet"
        size={phone ? undefined : "s"}
        icon="down"
        label={title}
        opens="dialog"
        expanded={open}
        onPress={toggle}
      />
      <span className="oh-vh" role="status">
        {action.feedback}
      </span>
    </div>
  );
}
