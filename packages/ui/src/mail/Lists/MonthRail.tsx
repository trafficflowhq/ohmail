import { useRef, type ReactNode } from "react";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import "./month-rail.css";

/** One step of the rail: a year, or a month of the year on show. */
export interface MonthRailEntry {
  id: string;
  /** As it is printed: "2026", "Nov". */
  label: string;
  /** Its whole name where the label is a short one: "November 2026". */
  title?: string;
  /** A year: it stands heavier than its months. */
  year?: boolean;
}

export interface MonthRailProps {
  /** The rail's name: "Month", or "Year" where it steps by years alone. */
  label: string;
  /** The steps, newest first, as the app lays them out for the room it has. */
  entries: readonly MonthRailEntry[];
  /** The step the list is at. */
  current?: string;
  /** Leave breathing room beside rows and more space above the steps on a phone. */
  spaced?: boolean;
  onPick?: (id: string, keyboard?: true) => void;
  /** The list it steps through: the rows, and what the list says under them. */
  children?: ReactNode;
}

/**
 * The way through a long list's time, at the list's right edge. It holds the list: the rail stays at the top of
 * the box the rows scroll in while they run under it, and the rows end where the rail starts. With no step to
 * take, the list stands as if alone: its boxes are there and draw nothing.
 */
export function MonthRail({ label, entries, current, spaced, onPick, children }: MonthRailProps) {
  /* A scroll can take the step under the keys away; the new current step then takes the place. */
  /* The whole box is the root: it stands with and without steps, so the keys can always be carried. */
  const rail = useRef<HTMLDivElement | null>(null);
  /* With steps, the current step or the last one; without, the tabbable row or the untabbable one. */
  const bare = entries.length === 0;
  const keys = useReplacementFocus(
    rail,
    bare
      ? '.oh-monthrail-list .oh-row-open[tabindex="0"]'
      : '.oh-monthrail-steps button[aria-current="true"]',
    bare ? '.oh-monthrail-list .oh-row-open[tabindex="-1"]' : ".oh-monthrail-steps button:last-child",
  );
  /* The same box with and without steps: rows that stand before the steps arrive keep their nodes, and the keys. */
  if (entries.length === 0)
    return (
      <div ref={rail} className="oh-monthrail" data-spaced={spaced ? "" : undefined} data-bare="">
        <div key="list" className="oh-monthrail-list">
          {children}
        </div>
      </div>
    );
  return (
    <div ref={rail} className="oh-monthrail" data-spaced={spaced ? "" : undefined}>
      <div key="keep" className="oh-monthrail-keep">
        <nav className="oh-monthrail-steps" aria-label={label} onFocus={keys.onFocus} onBlur={keys.onBlur}>
          {entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="oh-control oh-monthrail-step"
              data-year={entry.year ? "" : undefined}
              aria-current={entry.id === current ? "true" : undefined}
              aria-label={entry.title}
              data-tip={entry.title}
              onClick={(event) => {
                const button = event.currentTarget;
                if (event.detail === 0 && button === button.ownerDocument.activeElement)
                  onPick?.(entry.id, true);
                else onPick?.(entry.id);
              }}
            >
              {entry.label}
            </button>
          ))}
        </nav>
      </div>
      <div key="list" className="oh-monthrail-list">
        {children}
      </div>
    </div>
  );
}
