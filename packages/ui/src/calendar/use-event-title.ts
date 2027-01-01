import { useLayoutEffect, useRef, useState } from "react";
import { graphemeSegments } from "../base/graphemes.js";

let titleMeasure: CanvasRenderingContext2D | null = null;

function withEllipsis(text: string, width: number, measure: (text: string) => number): string {
  const segments = graphemeSegments(text);
  const letters = segments ? Array.from(segments, ({ segment }) => segment) : Array.from(text);
  let lo = 1;
  let hi = letters.length;
  let fitted = letters[0] ?? text;
  while (lo <= hi) {
    const count = Math.floor((lo + hi) / 2);
    const shortened = letters.slice(0, count).join("").trimEnd() + "…";
    if (measure(shortened) <= width) {
      fitted = shortened;
      lo = count + 1;
    } else {
      hi = count - 1;
    }
  }
  return fitted;
}

function fitTitle(title: string, lines: number, width: number, measure: (text: string) => number): string {
  const words = title.trim().split(/\s+/u);
  const wrapped: string[] = [];
  let line = "";
  let clipped = false;
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next) <= width) {
      line = next;
      continue;
    }
    if (line) {
      if (wrapped.length === lines - 1) {
        return [...wrapped, withEllipsis(line, width, measure)].join("\n");
      }
      wrapped.push(line);
      line = "";
    }
    if (measure(word) <= width) {
      line = word;
      continue;
    }
    clipped = true;
    wrapped.push(withEllipsis(word, width, measure));
    if (wrapped.length === lines) return wrapped.join("\n");
  }
  if (!Number.isFinite(lines) && !clipped) return title;
  if (line) wrapped.push(line);
  return wrapped.join("\n");
}

/** Fit timed blocks to their line limit. Card headings can wrap as far as their words fit. `onLine` is told how tall
    a line of it is drawn; `longest` is the width of its longest word, `width` the room a
    line has. */
export function useEventTitle(
  title: string,
  lines = Infinity,
  state?: string,
  onLine?: (line: number) => void,
) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fitted, setFitted] = useState<{ title: string; wording: string; longest: number; width: number }>();
  useLayoutEffect(() => {
    const element = ref.current;
    const view = element?.ownerDocument.defaultView;
    if (!element || !view || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const style = view.getComputedStyle(element);
      const width = Number.parseFloat(style.width);
      if (!(width > 0)) return;
      const line = Number.parseFloat(style.lineHeight);
      if (line > 0) onLine?.(line);
      titleMeasure ??= element.ownerDocument.createElement("canvas").getContext("2d");
      if (!titleMeasure) return;
      const measure = titleMeasure;
      measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      measure.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
      const widthOf = (text: string) => measure.measureText(text).width;
      const longest = Math.max(...title.trim().split(/\s+/u).map(widthOf));
      setFitted({ title, wording: fitTitle(title, lines, width, widthOf), longest, width });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    const fonts = element.ownerDocument.fonts;
    fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", fit);
    };
  }, [title, lines, state, onLine]);
  const current = fitted?.title === title ? fitted : undefined;
  return { ref, wording: current?.wording ?? title, longest: current?.longest ?? 0, width: current?.width };
}
