import { useId, type CSSProperties, type MouseEventHandler } from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { DescriptionWords } from "../../base/DescriptionWords.js";
import type { CalendarTone } from "../tone.js";
import { CalendarSquare } from "./CalendarSquare.js";
import "./out-of-sight-capsule.css";

/** One thing out of sight: an event in its calendar's square, one on no calendar yet, one found in mail, or dated mail. */
export type OutOfSightItem = (
  | { kind: "calendar"; tone: CalendarTone }
  | { kind: "outlined" }
  | { kind: "dashed" }
  | { kind: "mail"; icon: IconName }
) & {
  /** The day alone has the room to say the time and the title too. */
  text?: string;
  /** The same words with the state a reader must also hear; replaces the visible text in the description. */
  spoken?: string;
};

export interface OutOfSightCapsuleProps {
  /** The edge the things left by. */
  side: "above" | "below";
  /** What is wholly out of sight that way, the nearest first. Four are shown. */
  items: OutOfSightItem[];
  /** What a press does, said in full: the capsule shows squares and no word of its own. */
  label: string;
  /** What the nearest thing is called, in its own words, for the reader that hears the target. */
  description?: string;
  onPress?: MouseEventHandler<HTMLButtonElement>;
  /** Its day's column in the grid it stands in. */
  style?: Pick<CSSProperties, "gridColumn">;
}

const SHOWN = 4;

function mark(item: OutOfSightItem) {
  if (item.kind === "calendar") return <CalendarSquare eventMark="grid" tone={item.tone} />;
  if (item.kind === "mail") return <Icon name={item.icon} size={16} className="oh-oos-glyph" />;
  return <i className="oh-oos-sq" data-dashed={item.kind === "dashed" ? "" : undefined} aria-hidden />;
}

/**
 * What lies out of sight in a time grid, at the edge it left by: a chevron and the squares of what
 * is that way. A press goes to the nearest of them. With nothing out of sight there is no capsule.
 */
export function OutOfSightCapsule({
  side,
  items,
  label,
  description,
  onPress,
  style,
}: OutOfSightCapsuleProps) {
  const prefix = useId();
  if (items.length === 0) return null;
  const shown = items.slice(0, SHOWN);
  const details = shown
    .map((item, i) => (item.text ? `${prefix}-${i}` : ""))
    .filter(Boolean)
    .join(" ");
  // With no visible words to point at, the description stands in its own hidden node.
  const target = description !== undefined && details === "" ? `${prefix}-target` : null;
  const described = details || target || undefined;
  return (
    <button
      type="button"
      className="oh-control oh-oos"
      data-side={side}
      aria-label={label}
      {...(described ? { "aria-describedby": described } : {})}
      style={style}
      onClick={onPress}
    >
      <Icon name="down" size={16} className="oh-oos-way" />
      {description !== undefined && target !== null ? (
        <DescriptionWords id={target} text={description} />
      ) : null}
      {shown.map((item, i) => (
        <span className="oh-oos-item" key={i}>
          {item.text ? (
            item.spoken !== undefined && item.spoken !== item.text ? (
              <>
                <span className="oh-oos-text">{item.text}</span>
                <DescriptionWords id={`${prefix}-${i}`} text={item.spoken} />
              </>
            ) : (
              <span className="oh-oos-text" id={`${prefix}-${i}`}>
                {item.text}
              </span>
            )
          ) : null}
          {mark(item)}
        </span>
      ))}
    </button>
  );
}
