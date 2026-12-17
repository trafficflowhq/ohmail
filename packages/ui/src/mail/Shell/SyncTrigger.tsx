import type { Ref } from "react";
import { Button } from "../../base/index.js";
import { RailEntry } from "./RailEntry.js";
import "./sync-trigger.css";

export function SyncMeter({ percent, overall }: { percent: number; overall?: boolean }) {
  return (
    <span aria-hidden="true" className="oh-sync-meter" data-overall={overall ? "" : undefined}>
      <span className="oh-sync-fill" style={{ width: percent + "%" }} />
    </span>
  );
}

/** The rail pulls directly. The adjacent chevron and the phone header open activity. */
export function SyncTrigger({
  trigger,
  action,
  phone,
  label,
  title,
  loading,
  busy,
  syncing,
  issue,
  percent,
  open,
  toggle,
}: {
  trigger: Ref<HTMLButtonElement>;
  action: { label: string; shortcut: string; run: () => void };
  phone: boolean;
  label: string;
  title: string;
  loading: boolean;
  busy: boolean;
  syncing: boolean;
  issue?: string;
  percent: number | null;
  open: boolean;
  toggle: () => void;
}) {
  const badge = issue ? <span className="oh-sync-problem" aria-hidden="true" /> : null;
  return phone ? (
    <span className="oh-sync-phone" data-moving={syncing ? "" : undefined}>
      <Button
        ref={trigger}
        kind="quiet"
        icon="pull"
        label={title}
        opens="dialog"
        expanded={open}
        onPress={toggle}
      />
      {badge}
    </span>
  ) : (
    <div className="oh-railfoot-tools oh-sync-rail" data-loading={loading ? "" : undefined}>
      <RailEntry
        kind="tool"
        icon="pull"
        wrapLabel
        label={action.label}
        shortcut={action.shortcut}
        keyHint={action.shortcut}
        busy={busy}
        syncing={syncing}
        title={issue ?? action.label}
        onPress={action.run}
        count={percent === null ? undefined : percent + "%"}
        status={{
          description: issue,
          mark: (
            <>
              {badge}
              {percent !== null ? <SyncMeter overall percent={percent} /> : null}
            </>
          ),
        }}
      >
        {label}
      </RailEntry>
      <Button
        ref={trigger}
        kind="quiet"
        size="s"
        icon="down"
        label={title}
        opens="dialog"
        expanded={open}
        onPress={toggle}
      />
      <span className="oh-vh" role="status">
        {label === action.label ? "" : label}
      </span>
    </div>
  );
}
