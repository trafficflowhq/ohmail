import type { CSSProperties } from "react";
import { Button } from "../../base/index.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./send-state-chip.css";

export type SendStateChipState = "sending" | "sent" | "queued" | "offline" | "failed" | "held";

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
  /**
   * On a message of the thread: a send on its way wears the hot dot that beats, and a sent one the dot at rest (the
   * full stop) with quiet words. The other states keep their signs.
   */
  dot?: boolean;
}

const iconFor: Record<SendStateChipState, IconName> = {
  sending: "send",
  sent: "check",
  queued: "clock",
  offline: "clock",
  failed: "warn",
  held: "ask",
};

/** A send's small in-place state in the letter header. The action stays outside the live words. */
export function SendStateChip({
  state,
  children,
  act,
  place = "top",
  inline = false,
  dot = false,
}: SendStateChipProps) {
  const Tag = inline ? "span" : "p";
  const dotted = dot && (state === "sending" || state === "sent");
  return (
    <>
      <Tag
        className="oh-sendstate"
        data-state={state}
        data-dot={dot ? "" : undefined}
        {...(inline ? {} : { role: "status", "data-place": place })}
      >
        <span className="oh-sendstate-words">
          {dotted ? (
            <i className="oh-sendstate-dot" aria-hidden="true" />
          ) : (
            <Icon name={iconFor[state]} size={16} />
          )}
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

export interface UndoSendProps {
  /** "Undo". */
  label: string;
  /** How much of the window is left when it is drawn, and the whole window, in ms: the line runs out with it. */
  left: number;
  window: number;
  /** The key that takes it back, as `aria-keyshortcuts` spells it. */
  shortcut?: string;
  onPress?: () => void;
}

/** Undo, beside a send that waits out its window: a line under the word runs out with the time that is left. */
export function UndoSend({ label, left, window, shortcut, onPress }: UndoSendProps) {
  return (
    <button
      type="button"
      className="oh-control oh-undosend"
      aria-keyshortcuts={shortcut}
      style={
        {
          "--oh-undo-window": `${window}ms`,
          "--oh-undo-gone": `${Math.max(0, window - left)}ms`,
        } as CSSProperties
      }
      onClick={onPress}
    >
      <span>{label}</span>
      <i className="oh-undosend-line" aria-hidden="true" />
    </button>
  );
}
