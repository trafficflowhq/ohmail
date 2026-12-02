import { Button } from "../../base/index.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./send-state-chip.css";

export type SendStateChipState = "sending" | "sent" | "queued" | "offline" | "failed";

export interface SendStateChipProps {
  state: SendStateChipState;
  /** The localized words for this send state. */
  children: string;
  /** A retry or undo action, kept outside the live status text. */
  act?: { label: string; onPress?: () => void };
  /** Keep existing send-line queries and announcements pointed at the same status. */
  place?: "top" | "foot";
  /** Render an inline visual marker without creating a second live status announcement. */
  inline?: boolean;
}

const iconFor: Record<SendStateChipState, IconName> = {
  sending: "send",
  sent: "check",
  queued: "clock",
  offline: "clock",
  failed: "warn",
};

/** A send's small in-place state in the letter header. The action stays outside the live words. */
export function SendStateChip({ state, children, act, place = "top", inline = false }: SendStateChipProps) {
  const Tag = inline ? "span" : "p";
  return (
    <>
      <Tag
        className="oh-sendstate"
        data-state={state}
        {...(inline ? {} : { role: "status", "data-place": place })}
      >
        <span className="oh-sendstate-words">
          <Icon name={iconFor[state]} size={16} />
          <span className="oh-sendstate-label">{children}</span>
        </span>
      </Tag>
      {act ? (
        <Button kind="quiet" size="s" onPress={act.onPress}>
          {act.label}
        </Button>
      ) : null}
    </>
  );
}
