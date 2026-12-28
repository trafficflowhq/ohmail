import type { KeyboardEvent, ReactNode, Ref } from "react";
import { Button } from "../../base/index.js";
import "./scrollbars.css";
import "./sheet.css";

interface PaperProps {
  /** `plain`: a sheet. `list`: a column that is one sheet and cuts what scrolls in it. `wide`: a pane over two columns. */
  kind: "plain" | "list" | "wide";
  /** Keep the list mounted when the phone layout draws its own sheet. */
  bare?: boolean;
  /** This sheet owns scrolling and keeps room for the dock. */
  scroll?: boolean;
  /** Room at the head of a phone list, with extra clearance where the dock stands over its foot. */
  phoneListPadding?: "top" | "dock";
  /** A sheet that fills the rest of the pane and meets its bottom edge. */
  flushBottom?: boolean;
  /** The column's name, where it is a region of the window. */
  label?: string;
  /** The column has the keyboard: the face that rings such a column draws its ring. */
  focused?: boolean;
  children?: ReactNode;
}

interface ReadingProps {
  /** The reading column: every message a sheet of its own on the ground, under one head. */
  kind: "reading";
  /** A modal has the controls while this sheet is still drawn. */
  inert?: boolean;
  /** The whole sheet, including its foot, for returning focus when it closes. */
  ref?: Ref<HTMLDivElement>;
  label?: string;
  focused?: boolean;
  /**
   * The way back on a phone, first in the bar over the column: the place it returns to, as its word. `label` names
   * it where the word is not its whole name; without a word it is the arrow alone, and `label` is its name.
   */
  back?: { onPress?: () => void } & ({ word: string; label?: string } | { label: string; word?: undefined });
  /**
   * On a phone, the heading of what is read: it stands in the bar beside the way back and wraps under itself, so the
   * letter keeps the height a heading over it would take. While a reply is written in the column the bar is the way
   * back alone.
   */
  title?: string;
  /** What else stands in the bar over the column on a phone: the squares along it (under the way back, by a title). */
  top?: ReactNode;
  /** What stands beside the sheets: a conversation's squares. */
  gutter?: ReactNode;
  /** The first content in the scroller. */
  head?: ReactNode;
  /** A heading above the scrollport, kept visible while the sheets scroll. */
  fixedHead?: ReactNode;
  /**
   * What stands at the column's foot, over the panel: the reply being written. The sheets scroll above it, and the
   * panel takes a row of its own under it.
   */
  dock?: ReactNode;
  /** What floats over the column's foot: the action panel. */
  foot?: ReactNode;
  /** Align the action panel with the phone reading column's leading edge. */
  flushFoot?: boolean;
  /** The way back to the column's start (`JumpBack`): it stands at the column's right corner, over the foot. */
  jump?: ReactNode;
  /** The box the sheets scroll in, handed out: the read rule and the way back read it. */
  scroller?: Ref<HTMLDivElement>;
  /** Its name when the reader can reach the scroller as its own region. */
  scrollLabel?: string;
  /** The caller holds its own scroll position when the contents move. */
  manualScrollAnchor?: boolean;
  /** The Paper scroller can paint through the frame's top inset. */
  extendTop?: boolean;
  /** The sheets, oldest first. */
  children?: ReactNode;
}

export type SheetProps = PaperProps | ReadingProps;

/**
 * An unmodified sideways arrow pressed inside a horizontally scrollable part of the letter (a wide
 * table, a code block, or a link within one) belongs to that scroller, not to the frame: stop it here
 * so the frame's arrow bindings — which would close or walk away — never see the press. That holds at
 * the scroller's edge too: a held arrow must not leave the letter the moment the table ends.
 */
function sidewaysScrollOfTarget(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const view = event.currentTarget.ownerDocument.defaultView;
  if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return false;
  for (let at: Element | null = event.target; at && at !== event.currentTarget; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth) continue;
    const overflowX = view?.getComputedStyle(at).overflowX;
    if (overflowX === "auto" || overflowX === "scroll") return true;
  }
  return false;
}

/**
 * The box a reading column's sheets scroll in, found under `root` (the column itself, or anything around it):
 * for a part that does not draw the column and still walks into the open letter or reads how far it is scrolled.
 * Whoever draws the column takes the same box by `scroller`. `root` holds ONE reading column: under a root that
 * holds two (a stream's column and a letter's beside it) this answers the first in the page's order, so hand the
 * section of the column that is meant.
 */
export function readingScroller(root: ParentNode | null | undefined): HTMLElement | null {
  return root?.querySelector<HTMLElement>("[data-reading-scroll]") ?? null;
}

/**
 * What belongs together lies on one sheet. A sheet never lies on a sheet.
 *
 * As a reading column the sheets stand on the ground, at a reading width in a wide window, and the
 * column ends in their corners while one runs under its foot.
 */
export function Sheet(props: SheetProps) {
  const region = props.label ? ({ role: "region", "aria-label": props.label } as const) : {};
  const focused = props.focused ? "" : undefined;
  if (props.kind === "list" && props.bare) {
    return <div style={{ display: "contents" }}>{props.children}</div>;
  }
  if (props.kind !== "reading") {
    return (
      <div
        className="oh-sheet"
        data-kind={props.kind}
        data-phone-list-padding={props.phoneListPadding}
        data-flush-bottom={props.flushBottom ? "" : undefined}
        data-focused={focused}
        data-scroll={props.scroll ? "" : undefined}
        {...region}
      >
        {props.children}
      </div>
    );
  }
  const { back, title, top, gutter, head, fixedHead, dock, foot, jump, scroller, scrollLabel, children } =
    props;
  return (
    <div
      ref={props.ref}
      inert={props.inert}
      className="oh-sheet"
      data-kind="reading"
      data-flush-foot={props.flushFoot ? "" : undefined}
      data-extend-top={props.extendTop ? "" : undefined}
      data-gutter={gutter ? "" : undefined}
      data-focused={focused}
      {...region}
    >
      {back || title || top ? (
        <div className="oh-sheet-top" data-titled={title ? "" : undefined}>
          {back ? (
            <span className="oh-sheet-back">
              {back.word === undefined ? (
                <Button kind="quiet" icon="back" label={back.label} onPress={back.onPress} />
              ) : (
                <Button kind="quiet" icon="back" label={back.label ?? back.word} onPress={back.onPress}>
                  {back.word}
                </Button>
              )}
            </span>
          ) : null}
          {title ? <h2 className="oh-text oh-sheet-title">{title}</h2> : null}
          {top}
        </div>
      ) : null}
      {fixedHead ? <div className="oh-sheet-fixed-head">{fixedHead}</div> : null}
      <div className="oh-sheet-body">
        <div className="oh-sheet-gutter">{gutter}</div>
        <div
          ref={scroller}
          className="oh-sheet-scroll"
          data-reading-scroll=""
          role={scrollLabel ? "region" : undefined}
          aria-label={scrollLabel}
          data-manual-anchor={props.manualScrollAnchor ? "" : undefined}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (sidewaysScrollOfTarget(event)) event.stopPropagation();
          }}
        >
          {head}
          <div className="oh-sheet-run">{children}</div>
        </div>
      </div>
      {dock ? <div className="oh-sheet-dock">{dock}</div> : null}
      {foot ? (
        <div className="oh-sheet-foot">
          {jump}
          {foot}
        </div>
      ) : (
        jump
      )}
    </div>
  );
}
