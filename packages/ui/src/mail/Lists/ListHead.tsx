import { useLayoutEffect, useRef, type ReactNode } from "react";
import { EndDot, useReplacementFocus } from "../../base/index.js";
import { reachable } from "../../base/Overlays/overlay-focus.js";
import { cssRect } from "../../base/ui-zoom.js";
import "./list-head.css";

/** One part of the way to a place that lives inside a tree. */
export interface WayPart {
  label: string;
  /** Its whole name, where the label is a short one. */
  title?: string;
  /** Left out: a part that leads nowhere (a mailbox's name). */
  onPress?: () => void;
}

/** The way to a place inside a tree: where it starts, then each part above the place. */
export interface Way {
  parts: readonly WayPart[];
  /** The whole way in words, for the pointer's hint. */
  title: string;
  /** What stands for the parts a short line gives up. It opens the tree. */
  more: { label: string; onPress?: () => void };
}

export interface ListHeadProps {
  /** Where you are. */
  title: string;
  /** Allow a long name or address to share the line with the tools. */
  wrapTitle?: boolean;
  /** A panel nested beside the main view has a subordinate heading. */
  heading?: "h1" | "h2";
  /** Something there is open: the title ends in the hot dot. */
  hot?: boolean;
  lead?: ReactNode;
  /** The list's own tools, at the line's end: at most one loud thing, the doorbell. */
  aside?: ReactNode;
  asideClassName?: string;
  /** The way to a place that lives inside a tree. Its title is then content and may take two lines. */
  way?: Way;
  /**
   * What stands under the title on a line of its own: a search field, a filter, a line of segments (a place's
   * piles, a person's directions). The line never widens the head: segments wider than their list scroll sideways
   * inside it, the pressed one in view, and the line fades at each end that hides more.
   */
  below?: ReactNode;
  /** A separate search line when the controls above it can scroll sideways. */
  search?: ReactNode;
  /** A quiet line under the title, over what stands below: a person's address. */
  meta?: string;
  /** How many the list holds, in words, at the line's end before its tools: "1 draft". */
  count?: string;
  /**
   * The place's own sections, a `Seg` with their counts: beside the name with a pointer, the head's second
   * line under a finger, each as wide as its share of the list. The name's line keeps a place's first line.
   */
  sections?: ReactNode;
}

/* A way longer than its line gives up parts, never letters: the ones nearest the root, and one mark stands for them. */
function fitWay(line: HTMLElement): void {
  const parts = [...line.querySelectorAll<HTMLElement>("[data-part]")];
  const mark = line.querySelector<HTMLElement>("[data-more]");
  const held = line.ownerDocument.activeElement;
  for (const part of parts) part.hidden = false;
  if (mark) mark.hidden = true;
  const over = () => line.scrollWidth > line.clientWidth + 1;
  for (let i = 1; i < parts.length - 1 && over(); i++) {
    parts[i]!.hidden = true;
    if (mark) mark.hidden = false;
  }
  const where = held instanceof HTMLElement ? parts.indexOf(held) : -1;
  if (!(held instanceof HTMLElement) || where < 0 || !held.hidden) return;
  /* Focus moved elsewhere while the line was fitted: leave it be. */
  if (line.ownerDocument.activeElement !== held) return;
  const press = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLElement && el.tagName === "BUTTON" && !el.hidden;
  const to =
    mark && !mark.hidden && press(mark)
      ? mark
      : (parts.slice(where + 1).find(press) ?? parts.slice(0, where).reverse().find(press) ?? line);
  to.focus({ preventScroll: true });
}

/** Where you are, and the list's own tools. */
export function ListHead({
  title,
  wrapTitle = false,
  heading: Heading = "h1",
  hot,
  lead,
  aside,
  asideClassName,
  way,
  below,
  search,
  meta,
  count,
  sections,
}: ListHeadProps) {
  const line = useRef<HTMLParagraphElement>(null);
  /* The tools' own host: the last action clearing takes a bell away under a keyboard reader. */
  const tools = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    fitWay(el);
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => fitWay(el));
    watch.observe(el);
    return () => watch.disconnect();
  }, [way]);
  /* A press that gives way takes its button away; the place lands on the next opening part, else on the line. */
  const replacement = useReplacementFocus(
    line,
    (host) =>
      host.querySelector<HTMLButtonElement>(
        "button[data-part]:not([hidden]), button[data-more]:not([hidden])",
      ) ?? host,
  );
  /* A tool that clears while it holds the focus: the keys land on the next enabled button beside it, none if none is left. */
  const toolReplacement = useReplacementFocus(tools, (host) =>
    reachable(host).find((el) => el.matches("button:not([aria-disabled=true])")),
  );

  return (
    <header className="oh-listhead" data-way={way ? "" : undefined} data-sections={sections ? "" : undefined}>
      {lead}
      <Heading
        className="oh-text oh-display oh-listhead-title"
        data-wrap={wrapTitle ? "" : undefined}
        aria-label={wrapTitle ? title : undefined}
      >
        <EndDot kind={hot ? "hot" : "ink"}>{title}</EndDot>
      </Heading>
      {sections ? <div className="oh-listhead-sections">{sections}</div> : null}
      {!sections || count || aside ? (
        <div
          ref={tools}
          className={asideClassName ? `oh-listhead-aside ${asideClassName}` : "oh-listhead-aside"}
          {...toolReplacement}
        >
          {count ? <span className="oh-listhead-count">{count}</span> : null}
          {aside}
        </div>
      ) : null}
      {way || below || search || meta ? (
        <div className="oh-listhead-below">
          {meta ? <p className="oh-text oh-listhead-meta">{meta}</p> : null}
          {way ? (
            /* The line takes a programmatic focus when every press on it gave way; -1 adds no tab stop. */
            <p
              ref={line}
              tabIndex={-1}
              className="oh-text oh-listhead-way"
              title={way.title}
              {...replacement}
            >
              {way.parts[0] ? <WayStep key={0} part={way.parts[0]} first /> : null}
              {/* Where nothing opens, the mark only stands for the parts given up: it says the whole way, and takes
                  no press, so it is a mark and not a button. */}
              {way.more.onPress ? (
                <button
                  type="button"
                  className="oh-control oh-listhead-step"
                  data-more=""
                  hidden
                  aria-label={way.more.label}
                  onClick={way.more.onPress}
                >
                  …
                </button>
              ) : (
                <span
                  className="oh-control oh-listhead-step"
                  data-more=""
                  hidden
                  role="img"
                  aria-label={way.title}
                >
                  …
                </span>
              )}
              {way.parts.slice(1).map((part, index) => (
                <WayStep key={index + 1} part={part} first={false} />
              ))}
            </p>
          ) : null}
          {below ? <Run>{below}</Run> : null}
          {search ? <Run>{search}</Run> : null}
        </div>
      ) : null}
    </header>
  );
}

/* What stays in view after the pressed segment of a line that scrolls: the start of the one after it. */
const PEEK = 24;

/** The head's own line under its name: as wide as the head, whatever it holds, and scrolled inside itself. */
function Run({ children }: { children: ReactNode }) {
  const run = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = run.current;
    if (!el) return;
    /* The line says which of its ends hides more: its sheet fades those. */
    /* The chosen year must stay in reach: reveal it on the first real width and on each narrowing, never again. */
    let seen = 0;
    const ends = () => {
      const width = el.clientWidth;
      const overflow = el.scrollWidth - width;
      let left = el.scrollLeft;
      const fresh = width > 0 && (seen === 0 || width < seen);
      if (width > 0) seen = width;
      const on = fresh && overflow > 1 ? el.querySelector<HTMLElement>('[aria-pressed="true"]') : null;
      if (on) {
        const end = cssRect(on).right - cssRect(el).left + left;
        left = Math.min(overflow, Math.max(0, end + PEEK - width));
        el.scrollLeft = left;
      }
      el.toggleAttribute("data-less", left > 1);
      el.toggleAttribute("data-more", left < overflow - 1);
    };
    el.addEventListener("scroll", ends, { passive: true });
    // The initial resize arrives with layout complete, before the selected tab is painted.
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(ends) : null;
    if (watch) watch.observe(el);
    else ends();
    return () => {
      el.removeEventListener("scroll", ends);
      watch?.disconnect();
    };
  }, []);
  return (
    <div ref={run} className="oh-listhead-run">
      {children}
    </div>
  );
}

function WayStep({ part, first }: { part: WayPart; first: boolean }) {
  const order = first ? { "data-first": "" } : {};
  return part.onPress ? (
    <button
      type="button"
      className="oh-control oh-listhead-step"
      data-part=""
      aria-description={part.title === part.label ? undefined : part.title}
      data-tip={part.title}
      onClick={part.onPress}
      {...order}
    >
      {part.label}
    </button>
  ) : (
    <span className="oh-listhead-step" data-part="" title={part.title} {...order}>
      {part.label}
    </span>
  );
}

/** The list's own actions in its head's `aside`: icon buttons that act at once, side by side. */
export function ListHeadTools({ children }: { children: ReactNode }) {
  return <span className="oh-listhead-tools">{children}</span>;
}
