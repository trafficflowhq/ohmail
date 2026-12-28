import { useRef, type KeyboardEvent } from "react";
import { isComposingKey } from "../Overlays/composing-key.js";
import "./radio-lines.css";
import { Tag } from "./Tag.js";

export interface RadioLine<V extends string> {
  value: V;
  label: string;
  /** What this answer is about, in words: "12 messages". */
  note?: string;
  /** A word after its name: "Your plan". */
  tag?: string;
  /** A figure that ends its line: a plan's price. */
  figure?: string;
  /** An unavailable answer remains visible with its reason in the surrounding copy. */
  disabled?: boolean;
}

export interface RadioLinesProps<V extends string> {
  /** The question, said to a screen reader. */
  label: string;
  options: readonly RadioLine<V>[];
  value: V;
  onChange?: (value: V) => void;
  /**
   * `sheet`: on a sheet of settings each answer is one of the sheet's lines (a plan among the plans): its mark,
   * its name and tag, what it is about beside them and its figure at the line's end; under a finger what it is
   * about goes under the name. `switch`: one of two short words, on one track where there is room, and a line
   * each on the phone. Left out: a line each, with what it is about under it.
   */
  kind?: "sheet" | "switch";
  /** A write is under way: the group says busy and takes no more presses. */
  busy?: boolean;
  disabled?: boolean;
}

/** The step a key asks for: an arrow moves ±1, Home/End 'first'/'last'; null when the key belongs to the page or to an IME composition. */
export type ChoiceStep = -1 | 0 | 1 | "first" | "last";

export function choiceStep(e: KeyboardEvent<HTMLDivElement>): ChoiceStep | null {
  if (e.defaultPrevented || isComposingKey(e.nativeEvent) || e.ctrlKey || e.metaKey || e.altKey) return null;
  // A held Enter repeats: swallow the repeats so no button clicks twice.
  if (e.key === "Enter" && e.repeat) {
    e.preventDefault();
    return null;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowRight") return 1;
  if (e.key === "ArrowUp" || e.key === "ArrowLeft") return -1;
  if (e.key === "Home") return "first";
  if (e.key === "End") return "last";
  return 0;
}

/**
 * A key that claims a move: the key is swallowed here — no page scroll, no enclosing menu taking the focus — and
 * the index it lands on returns: the first or last place, or the arrow's wrap around the list.
 */
export function takeChoiceIndex(
  event: KeyboardEvent<HTMLDivElement>,
  step: ChoiceStep,
  at: number,
  length: number,
): number {
  event.preventDefault();
  event.stopPropagation();
  if (step === "first") return 0;
  if (step === "last") return length - 1;
  return (at + step + length) % length;
}

/** Two answers with consequences. The choice takes effect at once; the arrows move it. */
export function RadioLines<V extends string>({
  label,
  options,
  value,
  onChange,
  kind,
  busy,
  disabled,
}: RadioLinesProps<V>) {
  const group = useRef<HTMLDivElement | null>(null);
  // The arrows and the tab stop walk the enabled choices only: a disabled button cannot take the focus.
  const enabled = options.flatMap((option, i) => (disabled || option.disabled ? [] : [i]));
  const stop = enabled.find((i) => options[i]!.value === value) ?? enabled[0];
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = choiceStep(e);
    if (step === null || busy) return;
    if (e.key === "Enter") {
      const form = e.currentTarget.closest("form");
      if (form === null) return;
      e.preventDefault();
      const controls = form.ownerDocument.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        'button, input[type="submit"], input[type="image"]',
      );
      /* Activate the default submitter so validation and a disabled Continue are respected. */
      Array.from(controls)
        .find((control) => control.form === form && (control.type === "submit" || control.type === "image"))
        ?.click();
      return;
    }
    if (!step) return;
    if (stop === undefined) return;
    const radios = Array.from(group.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
    // Step from the radio taking the key, not the value: fast presses move on before a re-render arrives.
    const taking = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[role="radio"]') : null;
    const at =
      taking !== null && enabled.indexOf(radios.indexOf(taking)) >= 0
        ? enabled.indexOf(radios.indexOf(taking))
        : Math.max(0, enabled.indexOf(stop));
    const to = enabled[takeChoiceIndex(e, step, at, enabled.length)]!;
    onChange?.(options[to]!.value);
    radios[to]?.focus();
  };
  return (
    <div
      ref={group}
      className="oh-radiolines"
      role="radiogroup"
      aria-label={label}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      data-kind={kind}
      onKeyDown={move}
    >
      {options.map((option, i) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className="oh-control oh-radioline"
            role="radio"
            aria-checked={checked}
            disabled={disabled || option.disabled}
            tabIndex={i === stop ? 0 : -1}
            onClick={() => !busy && onChange?.(option.value)}
          >
            {kind === "sheet" ? <i className="oh-radioline-mark" aria-hidden="true" /> : null}
            <span className="oh-radioline-word">
              {option.label}
              {option.tag ? <Tag>{option.tag}</Tag> : null}
            </span>
            {option.note ? <small className="oh-radioline-note">{option.note}</small> : null}
            {option.figure ? <b className="oh-radioline-figure">{option.figure}</b> : null}
          </button>
        );
      })}
    </div>
  );
}
