import { useLayoutEffect, useRef, useState } from "react";
import { cssRect } from "../../base/ui-zoom.js";
import "./now-line.css";

export interface NowLineProps {
  /** Where now stands on the hours it is drawn in, in px from their first hour. */
  top: number;
}

/**
 * The dot and quiet stroke stay visible over events. In the clear stretches the stroke
 * returns to the full accent.
 */
export function NowLine({ top }: NowLineProps) {
  const line = useRef<HTMLElement>(null);
  const [stretches, setStretches] = useState<readonly Stretch[]>([]);
  useLayoutEffect(() => {
    const node = line.current;
    const column = node?.parentElement;
    if (!node || !column) return;
    const measure = () => {
      const next = clearStretches(node, column);
      setStretches((previous) =>
        previous.length === next.length &&
        previous.every(([start, end], i) => start === next[i]![0] && end === next[i]![1])
          ? previous
          : next,
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => observer.disconnect();
  });
  return (
    <i ref={line} className="oh-now" data-today-pulse-target="now" aria-hidden style={{ top }}>
      <span className="oh-now-base" />
      {stretches.map(([start, end]) => (
        <span className="oh-now-stroke" key={start} style={{ left: start, width: end - start }} />
      ))}
    </i>
  );
}

type Stretch = readonly [start: number, end: number];

function clearStretches(line: HTMLElement, column: HTMLElement): Stretch[] {
  const rule = cssRect(line);
  const day = cssRect(column);
  const blocks = [...column.querySelectorAll(":scope > :is(.oh-ev, .oh-tg-mark, .oh-tg-free)")]
    .map(cssRect)
    .filter((box) => box.width > 0 && box.bottom > rule.top && box.top < rule.bottom)
    .sort((a, b) => a.left - b.left);

  const stretches: Stretch[] = [];
  let start = day.left;
  for (const block of blocks) {
    if (block.left >= rule.right) break;
    if (block.left > start) stretches.push([start - rule.left, block.left - rule.left]);
    start = Math.max(start, block.right);
  }
  if (start < rule.right) stretches.push([start - rule.left, rule.width]);
  return stretches;
}
