import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { guardRepeatPress, KeyHint } from "../../base/index.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import { activeShortcut } from "../../base/Primitives/KeyHint.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./action-panel.css";
import { fitPanel } from "./fit-panel.js";

/** One verb of the panel. */
export interface PanelVerb {
  /** Its name in what the panel hands back: a press, and what folded. */
  id: string;
  label: string;
  /**
   * Its name where the sentence says more than the word drawn (the read slot over a conversation: "Mark 2 unread
   * messages as read" beside "Mark read"): what a screen reader says and the pointer's hint reads. Left out: `label`.
   */
  name?: string;
  tooltip?: string;
  icon?: IconName;
  /** The key that runs it, as it is printed: in the pointer's hint, and on the verb where key hints are shown. */
  keyHint?: string;
  /** The active binding in aria-keyshortcuts syntax. */
  shortcut?: string;
  /** The composer shows Send’s hint while the person is writing. */
  shortcutWhileWriting?: boolean;
  /** `ink`: the one capsule of the view. `soft`: one of several answers of one weight. Left out: a word that acts. */
  kind?: "ink" | "soft";
  /** 0 never folds. Otherwise the highest folds behind More first, of equals the later one. Left out: 9. */
  rank?: number;
  /** A verb of the floor: the order in which it gives up its word once nothing is left to fold. */
  wordOrder?: number;
  /** The label identifies this action’s target and stays visible in a compact panel. */
  keepLabel?: boolean;
  /** It gives up its word before anything folds: the lowest number first, of equals the earlier one. */
  wordFirst?: number;
  /** Verbs of one segment stand together; a new segment stands a little apart. */
  segment?: string;
  /** It stands apart whatever its segment: the read slot. */
  apart?: boolean;
  /** A toggle: whether it holds. */
  pressed?: boolean;
  dialog?: { readonly id: string; readonly open: boolean };
  /** It opens a menu of its own, upward: a caret after its word, turned while the menu stands. */
  opens?: "menu";
  /** Its menu stands open. */
  expanded?: boolean;
  /** A menu of its own without the visible caret: the state is only announced. */
  menuOpen?: boolean;
  closeLabel?: string;
  /** Short of its word its sign stands in a circle: the place (`fill`, a capsule with its word), the Later group. */
  circle?: "fill" | "outline";
  disabled?: boolean;
  /** The reason shown in the pointer hint for a disabled verb. */
  disabledHint?: string;
  /**
   * It rests and still takes a press, which says why it does nothing (Send over a letter too long to send): drawn as
   * a verb that is off, said as one (`aria-disabled`), its press handed on. `disabled` wins over it.
   */
  resting?: boolean;
  /**
   * Refused for now, and why, in a sentence (Send with nothing written: "Write something or attach a file."): drawn and
   * said as `resting`, the sentence its pointer's hint, its press handed on so that it can say the sentence where the
   * person looks. `disabled` wins over it.
   */
  refused?: string;
  /** At work after its press (Send while the letter goes): said busy. */
  busy?: boolean;
  /** The widest label this slot ever shows, so that the panel keeps its width when the label changes. */
  widest?: string;
  /** A count that leads and stays when its word goes: "3", then "selected". The label is the two as one name. */
  counted?: { count: string; word: string; announce?: boolean };
  /** Its sign is the unread mark: the face that colours that mark draws the icon hot. */
  hotIcon?: boolean;
  /** A press: with the verb's own button, where a menu it opens stands. */
  onPress?: (at: HTMLElement) => void;
  /** Protect the next control at this position, including a new scrim if this opens a dialog. */
  guardRepeat?: true | "scrim";
}

/** A label in the panel that is no button: "2 of 5". */
export interface PanelNote {
  note: string;
  /** It never folds: what it says is the thing to read. */
  keep?: boolean;
  /** It gives way before any verb folds: the verbs matter more than what it adds. */
  yield?: boolean;
}

export interface ActionPanelProps {
  /** The toolbar's name. */
  label: string;
  items: readonly (PanelVerb | PanelNote)[];
  /**
   * What stands behind the panel. It is drawn only while something is behind it or something folded. It says
   * whether its menu stands open, as every control that opens one: shut where `expanded` is not handed.
   */
  more?: {
    label: string;
    behind: boolean;
    apart?: boolean;
    expanded?: boolean;
    closeLabel?: string;
    onPress?: (at: HTMLElement, event: MouseEvent<HTMLButtonElement>) => void;
  };
  /** Key hints are switched on. */
  keysShown?: boolean;
  /** Let paired answers share the phone width and wrap instead of scrolling. */
  wrapLabels?: boolean;
  /** How it stands before it has measured its room: the verbs that are folded, and those that show their icon alone. */
  folded?: readonly string[];
  short?: readonly string[];
  /** The verbs that did not fit, whenever that changes: the app offers them behind More. */
  onFold?: (ids: readonly string[]) => void;
}

const isNote = (item: PanelVerb | PanelNote): item is PanelNote => "note" in item;

/**
 * The verbs of what is open, in one panel at the foot of its column. It never wraps and never clips:
 * short of room, verbs fold behind More by rank, then the floor gives up its words.
 */
export function ActionPanel({
  label,
  items,
  more,
  keysShown,
  folded,
  short,
  onFold,
  wrapLabels,
}: ActionPanelProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const told = useRef("");
  const tell = useRef(onFold);
  tell.current = onFold;
  /* What the bar is fitted for, by what it draws (a press is not drawn): a render that hands the same verbs anew fits
     nothing. Each fit lays the page out, and the column a panel stands in redraws at every step of the cursor. */
  const drawn = JSON.stringify(items);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => {
      const ids = fitPanel(el);
      if (ids.join("\n") === told.current) return;
      told.current = ids.join("\n");
      tell.current?.(ids);
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    // The bar itself too: a face that arrives late makes its words wider in the same room.
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, [drawn, more?.behind, keysShown, wrapLabels]);
  /* A fold takes a focused button away: the place lands on the visible More button, not on the page. */
  const replacement = useReplacementFocus(wrap, "button[data-more]:not([hidden]):not(:disabled)");

  let segment = "";
  const anyFolded = Boolean(folded?.length);
  return (
    <div
      ref={wrap}
      className="oh-actionpanel"
      onFocus={replacement.onFocus}
      onBlur={replacement.onBlur}
      data-folds={onFold ? "" : undefined}
      data-wrap-labels={wrapLabels ? "" : undefined}
    >
      <div className="oh-actionpanel-bar" role="toolbar" aria-label={label}>
        {items.map((item, index) => {
          if (isNote(item)) {
            return (
              <span
                key={`note-${index}`}
                className="oh-actionpanel-note"
                data-note=""
                data-keep={item.keep ? "" : undefined}
                data-yield={item.yield ? "" : undefined}
                aria-hidden={label !== "" && item.note === label ? true : undefined}
              >
                {item.note}
              </span>
            );
          }
          const apart = (index > 0 && (item.segment ?? "") !== segment) || item.apart;
          segment = item.segment ?? "";
          return (
            <Verb
              key={item.id}
              verb={item}
              apart={Boolean(apart)}
              keysShown={keysShown}
              folded={folded?.includes(item.id)}
              short={short?.includes(item.id)}
            />
          );
        })}
        {more ? (
          <button
            type="button"
            className="oh-control oh-actionpanel-verb"
            data-more=""
            data-behind={more.behind ? "" : undefined}
            data-apart={segment || more.apart ? "" : undefined}
            hidden={!more.behind && !anyFolded}
            aria-label={more.closeLabel ?? more.label}
            data-close={more.closeLabel ? "" : undefined}
            data-tip={more.label}
            aria-haspopup="menu"
            aria-expanded={more.expanded ?? false}
            onClick={(event) => more.onPress?.(event.currentTarget, event)}
          >
            <Icon name={more.closeLabel ? "x" : "more"} size={20} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface VerbProps {
  verb: PanelVerb;
  apart: boolean;
  keysShown?: boolean;
  /** Let paired answers share the phone width and wrap instead of scrolling. */
  wrapLabels?: boolean;
  folded?: boolean;
  short?: boolean;
}

function Verb({ verb, apart, keysShown, folded, short }: VerbProps) {
  const name = verb.closeLabel ?? verb.name ?? verb.label;
  /* What the name does not say: nothing where it says all of it. */
  const more = verb.disabledHint ?? verb.tooltip ?? (verb.disabled ? undefined : verb.refused);
  const words = useDescriptionWords(more === name ? undefined : more);
  return (
    <button
      type="button"
      className="oh-control oh-actionpanel-verb"
      data-id={verb.id}
      data-kind={verb.kind}
      data-rank={verb.rank ?? 9}
      data-word-order={verb.wordOrder}
      data-keep-label={verb.keepLabel ? "" : undefined}
      data-word-first={verb.wordFirst}
      data-segment={verb.segment}
      data-apart={apart ? "" : undefined}
      data-signed={verb.icon ? "" : undefined}
      data-counted={verb.counted ? "" : undefined}
      data-hot-icon={verb.hotIcon ? "" : undefined}
      data-short={short ? "" : undefined}
      hidden={folded}
      aria-label={name}
      data-close={verb.closeLabel ? "" : undefined}
      aria-keyshortcuts={activeShortcut(verb)}
      data-shortcut-hint={activeShortcut(verb) && !verb.shortcutWhileWriting ? verb.keyHint : undefined}
      data-shortcut-send={verb.shortcutWhileWriting ? "" : undefined}
      {...words.attrs}
      data-tip={
        verb.disabledHint ??
        verb.tooltip ??
        (verb.refused !== undefined && !verb.disabled
          ? verb.refused
          : verb.keyHint
            ? `${verb.name ?? verb.label} · ${verb.keyHint}`
            : (verb.name ?? verb.label))
      }
      aria-pressed={verb.pressed}
      aria-haspopup={
        verb.dialog ? "dialog" : verb.opens ? verb.opens : verb.menuOpen !== undefined ? "menu" : undefined
      }
      aria-expanded={
        verb.dialog?.open ??
        (verb.opens ? verb.expanded === true : verb.menuOpen !== undefined ? verb.menuOpen : undefined)
      }
      data-opens={verb.opens}
      data-open={verb.expanded ? "" : undefined}
      data-circle={verb.circle}
      aria-controls={verb.dialog?.open ? verb.dialog.id : undefined}
      disabled={verb.disabled}
      aria-disabled={(verb.resting || verb.refused !== undefined) && !verb.disabled ? true : undefined}
      aria-busy={verb.busy || undefined}
      onClick={(event) => {
        if (verb.guardRepeat) guardRepeatPress(event, { scrim: verb.guardRepeat === "scrim" });
        verb.onPress?.(event.currentTarget);
      }}
    >
      {verb.icon && verb.circle ? (
        <span className="oh-actionpanel-circle">
          <Icon name={verb.closeLabel ? "x" : verb.icon} size={18} />
        </span>
      ) : verb.icon ? (
        <Icon name={verb.icon} size={20} />
      ) : null}
      <span
        className="oh-actionpanel-label"
        data-wide={verb.widest ? "" : undefined}
        /* A count that leads is said, whole, when it changes: how many are picked. */
        aria-live={verb.counted && verb.counted.announce !== false ? "polite" : undefined}
        aria-atomic={verb.counted && verb.counted.announce !== false ? true : undefined}
      >
        {verb.counted ? <b className="oh-actionpanel-count">{verb.counted.count}</b> : null}
        {verb.counted ? (
          <span className="oh-actionpanel-word"> {verb.counted.word}</span>
        ) : verb.widest ? (
          <span>{verb.label}</span>
        ) : (
          verb.label
        )}
        {verb.widest ? (
          <i className="oh-actionpanel-widest" aria-hidden="true">
            {verb.widest}
          </i>
        ) : null}
      </span>
      {verb.opens ? (
        <span className="oh-actionpanel-caret" aria-hidden="true">
          <Icon name="down" size={16} />
        </span>
      ) : null}
      {verb.keyHint ? (
        <KeyHint shown={keysShown} unsaid>
          {verb.keyHint}
        </KeyHint>
      ) : null}
      {words.words}
    </button>
  );
}
