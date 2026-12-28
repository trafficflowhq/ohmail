import { KeyHint } from "../../base/index.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./doorbell.css";

export interface DoorbellProps {
  /** How many wait, as it is printed. The app leaves the doorbell out at zero. */
  count: string;
  ink?: boolean;
  /** Action's yellow, the count and its sign in ink: never the hot of who waits. */
  act?: boolean;
  /** The place's sign before the count (the Screener's door, Action's bolt). */
  icon?: IconName;
  word?: string;
  /** Its name, with where it leads: "6 waiting, Screener". */
  label: string;
  /** The keys that go there. Drawn only where key hints are switched on. */
  keyHint?: string;
  keyShown?: boolean;
  /** Somebody just arrived: it knocks and rings out once. */
  ringing?: boolean;
  /** It opens a panel over the view, and whether that stands open. Left out: it leads to a place. */
  expanded?: boolean;
  /** What press opens for readers: only set when it opens a dialog (the phone's invitations). */
  opens?: "dialog";
  onPress?: () => void;
}

/** How many wait at the door, and the way there: the one hot field in a head. */
export function Doorbell({
  count,
  ink,
  act,
  icon,
  word,
  label,
  keyHint,
  keyShown,
  ringing,
  expanded,
  opens,
  onPress,
}: DoorbellProps) {
  return (
    <button
      type="button"
      className="oh-control oh-display oh-doorbell"
      data-ink={ink ? "" : undefined}
      data-act={act ? "" : undefined}
      data-icon={icon ? "" : undefined}
      data-word={word ? "" : undefined}
      data-ringing={ringing ? "" : undefined}
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={opens}
      onClick={onPress}
    >
      {icon ? <Icon name={icon} size={16} /> : null}
      <span className="oh-doorbell-count">{count}</span>
      {word && <span className="oh-doorbell-word">{word}</span>}
      {keyHint && keyShown ? <KeyHint shown>{keyHint}</KeyHint> : null}
    </button>
  );
}
