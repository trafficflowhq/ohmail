import {
  useId,
  useRef,
  useState,
  type FocusEventHandler,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { Button } from "../Primitives/Button.js";
import { useReplacementFocus } from "../use-replacement-focus.js";
import { EndDot } from "../Primitives/EndDot.js";
import type { IconName } from "../../icons/Icon.js";
import { useSaidOnArrival } from "../said-on-arrival.js";
import { ActivityLine } from "./ActivityLine.js";
import { NoticeSplit } from "./NoticeSplit.js";
import "./notice.css";

export interface NoticeAct {
  label: string;
  onPress: () => void;
  /** Off: while the notice's other answer is under way. */
  disabled?: boolean;
  /**
   * Under way after its own press: the answer stays where it is, off to a second press and said busy, and the keys
   * of the person who pressed it stay on it. An answer taken away while it runs drops them onto the page.
   */
  busy?: boolean;
  /** A quiet act stays a word even when it is the only answer. */
  kind?: "quiet" | "two";
  /** Keeps the slot's key when only the label's count changes; never reaches the DOM. */
  actionId?: string;
}

type NoticeButton = Omit<NoticeAct, "onPress"> & {
  onPress: MouseEventHandler<HTMLButtonElement>;
};

function actKey(act: NoticeButton): string {
  return act.actionId ?? act.label;
}

/** The open answer button at its place among the notice's own answers. */
function openAt(index: number): string {
  return (
    ":scope > .oh-notice-acts:not(.oh-notice-related) > button:nth-child(" +
    (index + 1) +
    "):not(:disabled):not([aria-disabled=true])"
  );
}

/** The focused button's answer key when it is one of the open answers, else undefined. */
function focusedActKey(
  root: HTMLElement | null,
  target: EventTarget,
  acts: NoticeProps["acts"],
  collapsed: boolean,
): string | undefined {
  if (collapsed || !acts || !(target instanceof HTMLButtonElement)) return undefined;
  const box = root?.querySelector(":scope > .oh-notice-acts:not(.oh-notice-related)");
  if (!box) return undefined;
  const buttons = Array.from(box.children).filter(
    (child): child is HTMLButtonElement => child instanceof HTMLButtonElement,
  );
  const act = acts[buttons.indexOf(target)];
  return act ? actKey(act) : undefined;
}

export interface NoticeProps {
  /** Where the one slot is: the rail's foot, or the bar over a list where no rail stands. */
  place: "rail" | "bar";
  /** What is true, in six words or fewer. It ends in the dot, except on the small card (`compact`). */
  title: string;
  /** Hot while it needs you. */
  hot?: boolean;
  /** Draw a waiting line and put the count below the title. */
  progress?: boolean;
  /**
   * The small card for a short status and its answers. Its title is a line of small text, so no dot ends it.
   * `inline`: one line, the answers at its end.
   * `split`: two columns, the quiet answer under the title and the other one a round press with `icon` alone.
   */
  compact?: boolean | "inline" | "split";
  /** The sign of the round press, or of what is waited for. */
  icon?: IconName;
  /** A download meter. Null lets it run without a known total. */
  progressPercent?: number | null;
  /** At most one line of detail or a progress count. */
  line?: ReactNode;
  /** Up to two answers: the first a small capsule, the second quiet by default. Left out where nothing can be done: it stands calm. */
  acts?: readonly [NoticeButton] | readonly [NoticeButton, NoticeButton];
  /** Related controls when the notice must keep existing ways to act. */
  related?: ReactNode;
  /** Keep the title visible while folding away the detail and its actions. */
  disclosure?: { collapsed: boolean; label: string; onPress: () => void };
}

/** Something needs you. It stands in the one slot, one at a time. */
export function Notice(props: NoticeProps) {
  return props.compact === "split" ? <NoticeSplit {...props} /> : <NoticeCard {...props} />;
}

function NoticeCard({
  place,
  title,
  hot,
  progress,
  compact,
  progressPercent,
  line,
  acts,
  related,
  disclosure,
}: NoticeProps) {
  /* Said when it appears: its words are given to a screen reader once the region stands; its answers at once. */
  const held = useSaidOnArrival(true) ? true : undefined;
  const small = compact === true;
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  /* The answer that had focus, so a load gives its place back to it, not to the first one. */
  const [lastAnswer, setLastAnswer] = useState<string | undefined>(undefined);
  const collapsed = disclosure?.collapsed === true;
  const firstOpen = ".oh-notice-acts button:not(:disabled):not([aria-disabled=true])";
  const rememberedIndex = collapsed || !acts ? -1 : acts.findIndex((act) => actKey(act) === lastAnswer);
  const answerSelector = rememberedIndex >= 0 ? openAt(rememberedIndex) : firstOpen;
  const replacement = useReplacementFocus(
    root,
    progressPercent !== undefined ? ".oh-notice-meter" : answerSelector,
    firstOpen,
  );
  const onRootFocus: FocusEventHandler<HTMLDivElement> = (event) => {
    replacement.onFocus(event);
    const key = focusedActKey(root.current, event.target, acts, collapsed);
    if (key !== undefined) setLastAnswer(key);
  };
  return (
    <div
      ref={root}
      onFocus={onRootFocus}
      onBlur={replacement.onBlur}
      className="oh-notice"
      role="status"
      tabIndex={progressPercent === undefined ? -1 : undefined}
      aria-labelledby={small ? titleId : undefined}
      data-place={place}
      data-progress={progress || undefined}
      data-compact={compact || undefined}
      data-collapsed={collapsed || undefined}
    >
      <p className="oh-text oh-notice-say" aria-hidden={held}>
        <b className="oh-notice-title" id={small ? titleId : undefined}>
          {small ? title : <EndDot kind={hot || progress ? "hot" : "ink"}>{title}</EndDot>}
        </b>
        {!collapsed &&
          line &&
          (progress ? (
            <>
              {" "}
              <span className="oh-notice-count">{line}</span>
            </>
          ) : (
            <> {line}</>
          ))}
        {progressPercent != null ? (
          <span className="oh-notice-percent" aria-hidden="true">
            {progressPercent}%
          </span>
        ) : null}
      </p>
      {progressPercent !== undefined ? (
        <div
          className="oh-notice-meter"
          role="progressbar"
          tabIndex={-1}
          aria-label={title}
          aria-valuenow={progressPercent ?? undefined}
        >
          {progressPercent === null ? (
            <ActivityLine />
          ) : (
            <span className="oh-notice-meter-fill" style={{ width: `${progressPercent}%` }} />
          )}
        </div>
      ) : null}
      {progress ? <ActivityLine /> : null}
      {acts || disclosure ? (
        <div className="oh-notice-acts">
          {!collapsed &&
            acts?.map((act, i) => (
              <Button
                key={act.actionId ?? act.label}
                size="s"
                kind={act.kind ?? (i ? "quiet" : "ink")}
                onPress={act.onPress}
                disabled={act.disabled}
                busy={act.busy}
              >
                {act.label}
              </Button>
            ))}
          {disclosure ? (
            <Button size="s" kind="quiet" expanded={!collapsed} onPress={disclosure.onPress}>
              {disclosure.label}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!collapsed && related ? <div className="oh-notice-acts oh-notice-related">{related}</div> : null}
    </div>
  );
}
