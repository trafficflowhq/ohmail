import { useId, useRef } from "react";
import { Button, type IconName } from "../../base/index.js";
import { DescriptionWords } from "../../base/DescriptionWords.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import "./letter-views.css";

/** One way to see the letter: Show images, Adapt to dark, Show as text. */
export interface LetterView {
  id: string;
  label: string;
  /** The whole sentence the way acts on, where the short label only names it. */
  title?: string;
  icon?: IconName;
  /** Offered under a finger only: with a pointer the way stands where the letter has no layout of its own. */
  touchOnly?: boolean;
  onPress?: () => void;
}

export interface LetterViewsProps {
  /** The group's name for a screen reader. */
  label: string;
  views: readonly LetterView[];
}

/** The ways to see a letter: quiet words at the trailing edge, above it. */
export function LetterViews({ label, views }: LetterViewsProps) {
  const root = useRef<HTMLDivElement | null>(null);
  const prefix = useId();
  const replacement = useReplacementFocus(root, ".oh-letterviews-way:not([data-touch-only]) button");
  if (!views.length) return null;
  return (
    <div
      ref={root}
      className="oh-letterviews"
      role="group"
      aria-label={label}
      onFocus={replacement.onFocus}
      onBlur={replacement.onBlur}
    >
      {views.map((view, index) => {
        const said = view.title && view.title !== view.label ? `${prefix}-${index}` : undefined;
        return (
          <span
            key={view.id}
            className="oh-letterviews-way"
            data-touch-only={view.touchOnly ? "" : undefined}
          >
            <Button kind="quiet" size="s" icon={view.icon} onPress={view.onPress} describedBy={said}>
              {view.label}
            </Button>
            {said && view.title ? <DescriptionWords id={said} text={view.title} /> : null}
          </span>
        );
      })}
    </div>
  );
}
