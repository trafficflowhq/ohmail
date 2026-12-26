import { useRef, type KeyboardEvent } from "react";
import { MONO_PALETTES } from "@ohmail/tokens/mono-palettes";
import "./palette-swatches.css";

export interface PaletteSwatchesProps {
  /** The group's name: "Mono palette". */
  readonly label: string;
  /** Standard's name, for the first swatch (Mono's own pair). */
  readonly standard: string;
  /** The chosen palette's slug; null is Standard. */
  readonly value: string | null;
  /** The scheme the swatches are drawn in: the page's resolved one, so each shows what choosing it paints. */
  readonly scheme: "light" | "dark";
  readonly onChange: (next: string | null) => void;
}

/**
 * Mono's palettes as one row of small swatches: each fills with the palette's panel and carries its accent, the chosen
 * one ringed. A radio group with one stop in the tab order: the arrows, Home and End move and choose at once, so the
 * page repaints as the choice moves (the preview is the choice). Each swatch is named by its palette.
 */
export function PaletteSwatches({ label, standard, value, scheme, onChange }: PaletteSwatchesProps) {
  const row = useRef<HTMLDivElement>(null);
  const at = Math.max(
    0,
    MONO_PALETTES.findIndex((p) => p.slug === value),
  );
  const choose = (index: number) => {
    const next = MONO_PALETTES[(index + MONO_PALETTES.length) % MONO_PALETTES.length]!;
    if (next.slug !== value) onChange(next.slug);
    row.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[MONO_PALETTES.indexOf(next)]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Alt+arrows and Alt+Home are the browser's back, forward and top-of-page; the row leaves them alone.
    if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home")) {
      return;
    }
    // Ctrl and Command combinations (Ctrl+Home, Command+Up) are the browser's page keys.
    if (event.ctrlKey || event.metaKey) return;
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? at + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? MONO_PALETTES.length - 1
              : null;
    if (step === null) return;
    event.preventDefault();
    choose(step);
  };
  return (
    <div className="palette-swatches" role="radiogroup" aria-label={label} ref={row} onKeyDown={onKeyDown}>
      {MONO_PALETTES.map((palette, index) => {
        const name = palette.name ?? standard;
        const on = index === at;
        const { panel, accent } = palette[scheme];
        return (
          <button
            key={palette.slug ?? ""}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={name}
            data-tip={name}
            tabIndex={on ? 0 : -1}
            className="palette-swatch"
            style={{ "--swatch-panel": panel, "--swatch-accent": accent } as React.CSSProperties}
            onClick={() => choose(index)}
          >
            <i className="palette-swatch-accent" />
          </button>
        );
      })}
    </div>
  );
}
