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

/** The same pull arrow opens a card at the foot of the rail or a sheet from the list header. */
export function SyncTrigger({
  trigger,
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
        popup={{ trigger, open }}
        busy={busy}
        syncing={syncing}
        title={issue ?? title}
        onPress={toggle}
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
    </div>
  );
}
