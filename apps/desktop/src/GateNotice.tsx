/** The desktop notice for a mailbox that could not be opened. */
import type { ReactNode } from "react";
import { Button } from "@ohmail/ui";

import { DOOR_COPY } from "./door-copy.js";

export interface GateNoticeProps {
  /** The headline, when the state is not "cannot open your mailbox" — the key store's card. */
  title?: string;
  /** What went wrong, as one sentence. The only thing the three callers disagree about. */
  reason: string;
  /**
   * The label on the primary action — `desktopDoor.gateTryAgain` or `…reload`. Absent where no
   * press in this window changes the state: a button that re-reads the same answer is a lie.
   */
  actionLabel?: string;
  onAction?: () => void;
  /**
   * A SECOND WAY OUT, when the state genuinely has two — and only then. Three of the four
   * callers have exactly one honest remedy and pass nothing here: an engine that will not
   * start is retried, a render that threw is reloaded. The fourth is a paired install whose
   * pairing was revoked, where the remedies are opposites and the product's whole argument is
   * that the second one exists: pair with that computer again, OR stop depending on it and
   * open the mailbox from here. Offering only the first would make the notice a dead end for
   * anybody whose other machine is gone for good — the case the sentence most likely describes.
   */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /** Anything the caller wants under the action — used for nothing today. */
  children?: ReactNode;
  keepsServerMail?: boolean;
}

export function GateNotice({
  title,
  reason,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  children,
  keepsServerMail,
}: GateNoticeProps) {
  return (
    <div className="gate">
      <div className="gate-card">
        <span className="wordmark"><b>ohmail</b><em>.</em></span>
        <h1>{title ?? DOOR_COPY.gateCannotOpen}</h1>
        <p>{reason}</p>
        <div className="gate-actions">
          {actionLabel && onAction ? <Button onClick={onAction}>{actionLabel}</Button> : null}
          {/* GHOST, so the two do not read as equals. Re-pairing is what most people want and
              keeps everything as it is; setting this machine up on its own discards the copy and
              takes over the organizing, which is a bigger decision and should not be one press
              away from looking like the default. */}
          {secondaryLabel && onSecondary ? (
            <Button variant="ghost" onClick={onSecondary}>{secondaryLabel}</Button>
          ) : null}
        </div>
        {children}
        {keepsServerMail ? <p className="gate-foot">{DOOR_COPY.gateFoot}</p> : null}
      </div>
    </div>
  );
}
