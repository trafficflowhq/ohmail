import { useLayoutEffect, useRef, useState } from "react";
import { Count } from "./Count.js";
import { useReplacementFocus } from "../use-replacement-focus.js";
import "./seg.css";

export interface SegOption<V extends string> {
  value: V;
  label: string;
  /** Spoken label where the choice and its count are printed separately. */
  ariaLabel?: string;
  title?: string;
  /** How many stand behind this choice. Zero shows nothing. */
  count?: number | string;
}

export interface SegProps<V extends string> {
  /** The group's name, said to a screen reader. */
  label: string;
  /** Two to five short labels. */
  options: readonly SegOption<V>[];
  value: V;
  onChange?: (value: V) => void;
  disabled?: boolean;
  /** A write is under way: the group says busy and takes no more presses. */
  busy?: boolean;
  /** How close the segments stand on touch. Left out: measured, closer while the row is wider than its line. */
  fit?: SegFit;
  /** A quiet text-only choice, with no selected fill. */
  quiet?: boolean;
}

const FITS = ["wide", "tight", "tighter"] as const;
export type SegFit = (typeof FITS)[number];

/** Whether the segments need more room: the track is wider than what holds it, or a word is wider than its segment. */
export function segCrowded(track: Element): boolean {
  const room = track.parentElement;
  if (!room) return false;
  return (
    track.scrollWidth > room.clientWidth ||
    [...track.children].some((item) => item.scrollWidth > item.clientWidth)
  );
}

/**
 * How close a track's segments stand: `fit` where it is given, else measured, one step closer while
 * they are crowded, measured again when `again` changes. Every track of segments
 * in the kit measures the same way.
 */
export function useSegFit(fit: SegFit | undefined, again: unknown) {
  const track = useRef<HTMLSpanElement | null>(null);
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    if (fit) return;
    if (track.current && segCrowded(track.current) && measured < FITS.length - 1) setMeasured(measured + 1);
  }, [fit, measured, again]);
  return [track, fit ?? FITS[measured]] as const;
}

/** A name built from the label, " · " and the title already says the title; a description would echo it. */
function redundantDescription(option: SegOption<string>): string | undefined {
  const { ariaLabel, label, title } = option;
  if (ariaLabel === undefined || title === undefined) return title;
  return ariaLabel === `${label} · ${title}` ? undefined : title;
}

/** The choice that is on, still pressable. */
const PRESSED = 'button[aria-pressed="true"]:not(:disabled)';
/** Any pressable choice, the fallback when the pressed one is gone. */
const ENABLED = "button:not(:disabled)";

/** A few choices on one track. A choice takes effect at once. Not for moving between places. */
export function Seg<V extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  busy,
  fit,
  quiet = false,
}: SegProps<V>) {
  const [track, fits] = useSegFit(fit, options);
  const relay = useReplacementFocus(track, disabled ? (host) => host : PRESSED, ENABLED, true);
  // The choice last held focus, so the place returns to it when the group is pressable again.
  const chosen = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (disabled) return;
    const host = track.current;
    if (!host || host.ownerDocument.activeElement !== host) return;
    const from = chosen.current;
    const landed =
      (from?.parentElement === host ? from : null) ??
      host.querySelector<HTMLButtonElement>(PRESSED) ??
      host.querySelector<HTMLButtonElement>(ENABLED);
    landed?.focus({ preventScroll: true });
  }, [disabled, track]);
  return (
    <span
      ref={track}
      className="oh-seg"
      role="group"
      aria-label={label}
      tabIndex={-1}
      onFocus={relay.onFocus}
      onBlur={relay.onBlur}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      data-fit={fits}
      data-quiet={quiet ? "" : undefined}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="oh-control oh-seg-item"
          aria-label={option.ariaLabel}
          aria-description={redundantDescription(option)}
          data-tip={option.title}
          aria-pressed={option.value === value}
          disabled={disabled}
          onFocus={(event) => {
            chosen.current = event.currentTarget;
          }}
          onClick={() => !busy && onChange?.(option.value)}
        >
          {option.label}
          <Count>{option.count}</Count>
        </button>
      ))}
    </span>
  );
}
