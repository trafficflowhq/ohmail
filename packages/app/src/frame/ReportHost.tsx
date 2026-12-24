/** Reports at the foot, each drawn as its own announcement. */
import { useLayoutEffect } from "react";
import { openLayers, Report, watchLayers } from "@ohmail/ui/base";
import type { ReportSlotApi, SlotReport } from "./report-slot.js";

interface ColumnBox {
  readonly left: number;
  readonly width: number;
  readonly bottom: number;
}

/** A column's edges in the layout's own pixels, from the box the report is placed in. */
function columnIn(column: HTMLElement, root: Element): ColumnBox | null {
  let left = 0;
  let top = 0;
  let at: Element | null = column;
  while (at && at !== root) {
    if (!(at instanceof HTMLElement)) return null;
    left += at.offsetLeft;
    top += at.offsetTop;
    at = at.offsetParent;
  }
  return at === root && column.offsetWidth > 0
    ? { left, width: column.offsetWidth, bottom: top + column.offsetHeight }
    : null;
}

/** The list's scrollers, whose foot the band cuts away while a report stands there. */
const LIST_SCROLLERS = ".ob-scroll, .pl-scroll, .sc-scroll";

/**
 * The column the report belongs to on a frame with a rail at its side: the list's, or the wide pane's. A report at
 * the foot of the list keeps to the list's measure, as the design places it, and a long one takes a second line
 * rather than running past the list's edge; over a wide pane, or over a list that is the only column, it keeps that
 * measure in the column's middle. All are written on the report's own box, and only when they change. At the foot
 * of a list the list paints a band of its own ground under the report, over its rows and under its menus, and never
 * changes its layout for it, so no row shows under the report and no row moves when it comes or goes: the band's
 * height is returned, or `null` where the report keeps no band.
 */
function anchorReport(
  node: HTMLDivElement,
  frame: HTMLElement,
  footed: ReturnType<typeof selectionFootWatch>,
): { band: string | null; column: Element | null } {
  const root = node.offsetParent;
  const columns = frame.querySelector<HTMLElement>(":scope > .fr-columns");
  const wide = columns?.querySelector<HTMLElement>(":scope > .fr-main > .fr-wide:not([hidden])");
  const list = columns?.querySelector<HTMLElement>(":scope > .fr-main .fr-list");
  // Keep a report clear of actions without making every row depend on changes in the reader.
  const reading = columns?.querySelector(":scope > .fr-main > .fr-reading");
  node.toggleAttribute("data-reader", !!reading);
  node.toggleAttribute("data-reader-over", !!reading?.hasAttribute("data-over"));
  node.toggleAttribute("data-selection", !!list?.querySelector(".ob-foot, .pl-selection-foot"));
  footed.follow(list ?? null);
  const column = wide ?? list ?? columns?.querySelector<HTMLElement>(":scope > .fr-main") ?? null;
  const box = root && column ? columnIn(column, root) : null;
  if (!root || !box) {
    for (const name of ["--fr-report-left", "--fr-report-right", "--fr-report-width"])
      node.style.removeProperty(name);
    delete node.dataset.anchor;
    delete node.dataset.reportWrap;
    return { band: null, column };
  }
  const beside = !wide && column === list && columns?.dataset.columns === "2";
  const left = `${box.left}px`;
  const right = `${root.clientWidth - box.left - box.width}px`;
  const width = `${box.width}px`;
  const vars = [
    ["--fr-report-left", left],
    ["--fr-report-right", right],
    ["--fr-report-width", width],
  ] as const;
  for (const [name, value] of vars) {
    if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
  }
  const anchor = beside ? "list" : "wide";
  if (node.dataset.anchor !== anchor) node.dataset.anchor = anchor;
  if (beside && node.dataset.reportWrap === undefined) node.dataset.reportWrap = "";
  if (!beside && node.dataset.reportWrap !== undefined) delete node.dataset.reportWrap;
  // The band: the report and the gap below it, and that gap once more above it. It is the report's own height, never
  // where it stands for the moment (a letter over the list lifts it), so it holds however the columns change under
  // it. A list whose own selection foot stands at its end keeps its rows, and the report stands above that foot.
  if (
    !list ||
    column !== list ||
    node.offsetHeight === 0 ||
    list.querySelector(".ob-foot, .pl-selection-foot")
  )
    return { band: null, column };
  const gap = parseFloat(getComputedStyle(node).getPropertyValue("--s3")) || 0;
  const band = Math.ceil(node.offsetHeight + 2 * gap);
  return { band: band > 0 ? `${band}px` : null, column };
}

/**
 * A selection foot that comes or goes under a standing report changes the room the report keeps above it. Only a
 * change in whether the list has one is measured again, never each row drawn.
 */
function selectionFootWatch(node: HTMLDivElement, measure: () => void) {
  let list: Element | null = null;
  const seen =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          const foot = !!list?.querySelector(".ob-foot, .pl-selection-foot");
          if (foot !== node.hasAttribute("data-selection")) measure();
        });
  return {
    follow(next: Element | null) {
      if (next === list) return;
      seen?.disconnect();
      if (next) seen?.observe(next, { childList: true, subtree: true });
      list = next;
    },
    disconnect: () => seen?.disconnect(),
  };
}

const UNDER = "data-under-layer";

/**
 * A menu that opens over a standing report lies over it, so its Undo never covers the menu's verbs. A report that
 * comes while the menu stands is news, and lies over the menu.
 */
function watchUnder(node: HTMLElement): () => void {
  let layers = openLayers();
  const news = new MutationObserver(() => node.removeAttribute(UNDER));
  news.observe(node, { childList: true });
  const stop = watchLayers(() => {
    const open = openLayers();
    if (open > layers) node.setAttribute(UNDER, "");
    else if (open === 0) node.removeAttribute(UNDER);
    layers = open;
  });
  return () => {
    stop();
    news.disconnect();
  };
}

const REPORT_ROW =
  '.oh-row[data-cursor], .oh-row-open[aria-pressed="true"], .oh-row-open[aria-current="true"]';

/** The row the keys stand on is kept whole above the band: its scroller moves it up as far as the band covers it. */
function keepCursorClear(frame: HTMLElement, band: string): void {
  const row = frame.querySelector<HTMLElement>(`.fr-list :is(${REPORT_ROW})`);
  const scroller = row?.closest<HTMLElement>(LIST_SCROLLERS);
  if (!row || !scroller || scroller.offsetHeight === 0) return;
  const port = scroller.getBoundingClientRect();
  const scale = port.height / scroller.offsetHeight || 1;
  const covered = row.getBoundingClientRect().bottom - (port.bottom - parseFloat(band) * scale);
  if (covered > 0) scroller.scrollTop += Math.ceil(covered / scale);
}

/** The ground the list's rows lie on, which the band is painted in: the first one drawn behind its scroller. */
function listGround(frame: HTMLElement): string | null {
  let at: Element | null = frame.querySelector(`.fr-list :is(${LIST_SCROLLERS})`);
  while (at) {
    const ground = getComputedStyle(at).backgroundColor;
    if (ground && ground !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(ground)) return ground;
    at = at.parentElement;
  }
  return null;
}

/**
 * Give the compact frame the report stack's height in CSS pixels while a report there acts, and none otherwise. The
 * value is written only when it changes: a report drawn anew at the same height restyles nothing below the frame.
 * On a frame with a rail at its side the report is anchored to its column instead (anchorReport).
 */
function measureRoom(node: HTMLDivElement | null) {
  const frame = node?.parentElement;
  if (!node || !frame) return;
  let room: string | null = null;
  let previous: Element | null = null;
  let watched: Element | null = null;
  let anchored: Element | null = null;
  let band: string | null = null;
  let settle = 0;
  const measure = () => {
    if (!node.isConnected) return;
    const side = Boolean(frame.dataset.rail) && frame.dataset.rail !== "dock";
    const placed = side ? anchorReport(node, frame, footed) : { band: null, column: null };
    if (placed.band !== band) {
      band = placed.band;
      if (band === null) {
        frame.style.removeProperty("--fr-report-band");
        frame.style.removeProperty("--fr-report-band-ground");
        delete frame.dataset.reportBand;
        walked.disconnect();
      } else {
        frame.style.setProperty("--fr-report-band", band);
        const ground = listGround(frame);
        if (ground) frame.style.setProperty("--fr-report-band-ground", ground);
        frame.dataset.reportBand = "";
        keepCursorClear(frame, band);
        // While the band stands, each step of the keys is kept clear of it as well.
        const list = frame.querySelector(".fr-list");
        walked.disconnect();
        if (list) {
          walked.observe(list, {
            subtree: true,
            attributes: true,
            attributeFilter: ["data-cursor", "aria-pressed", "aria-current"],
          });
        }
      }
    }
    if (side) {
      const main = frame.querySelector(":scope > .fr-columns > .fr-main");
      if (main !== watched) {
        if (watched) resized?.unobserve(watched);
        if (main) resized?.observe(main);
        if (main) moved?.observe(main, { childList: true });
        watched = main;
      }
      // The column's own width changes with a split the person drags, while the columns' box stays as it is.
      if (placed.column !== anchored) {
        if (anchored && anchored !== watched) resized?.unobserve(anchored);
        if (placed.column && placed.column !== watched) resized?.observe(placed.column);
        anchored = placed.column;
      }
    }
    // Place the whole stack once per action, before a pointer can reach Undo.
    const current = node.lastElementChild;
    if (current !== previous) {
      previous = current;
      node.style.removeProperty("margin-bottom");
      // Over a band of its own no row stands under the report.
      const row = current && band === null && frame.querySelector(REPORT_ROW);
      if (row) {
        const item = row.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const lift = box.bottom - item.top + 8;
        if (
          box.right > item.left &&
          box.left < item.right &&
          box.top < item.bottom &&
          box.bottom > item.top &&
          lift < box.top
        ) {
          node.style.marginBottom = lift + "px";
        }
      }
    }
    if (side) return;
    const height = node.querySelector("[data-report-action]") ? `${node.offsetHeight}px` : null;
    if (height === room) return;
    room = height;
    if (height === null) frame.style.removeProperty("--fr-report-height");
    else frame.style.setProperty("--fr-report-height", height);
  };
  const walked =
    typeof MutationObserver === "undefined"
      ? { observe: () => undefined, disconnect: () => undefined }
      : new MutationObserver(() => {
          if (band !== null && frame.isConnected) keepCursorClear(frame, band);
        });
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
  const footed = selectionFootWatch(node, measure);
  const drawn = typeof MutationObserver === "undefined" ? null : new MutationObserver(measure);
  // The columns change under a standing report: a letter opens over the list, a place draws a wide pane. The report's
  // own place follows the change once it is drawn, so the columns are read again on the next frame.
  const moved =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          measure();
          if (typeof requestAnimationFrame === "undefined") return;
          cancelAnimationFrame(settle);
          settle = requestAnimationFrame(measure);
        });
  measure();
  resized?.observe(node);
  drawn?.observe(node, { childList: true, subtree: true, attributeFilter: ["data-report-action"] });
  const columns = frame.querySelector(":scope > .fr-columns");
  if (columns) moved?.observe(columns, { attributes: true, attributeFilter: ["data-columns", "data-wide"] });
  return () => {
    resized?.disconnect();
    drawn?.disconnect();
    moved?.disconnect();
    footed.disconnect();
    walked.disconnect();
    if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(settle);
    frame.style.removeProperty("--fr-report-height");
    frame.style.removeProperty("--fr-report-band");
    frame.style.removeProperty("--fr-report-band-ground");
    delete frame.dataset.reportBand;
  };
}

/** The report's box as the frame holds it: the room it hands the frame, and what lies over what. */
export function measureReport(node: HTMLDivElement | null) {
  const stopRoom = measureRoom(node);
  const stopUnder = node && watchUnder(node);
  return () => {
    stopRoom?.();
    stopUnder?.();
  };
}

export function ReportHost({
  slot,
  hideKeyedUndo = false,
}: {
  slot: Pick<ReportSlotApi, "state" | "gone" | "presented">;
  hideKeyedUndo?: boolean;
}) {
  const { standing, notices } = slot.state;
  const hidden = hideKeyedUndo && standing?.kind === "undo" && Boolean(standing.press?.keyHint);
  const calendarId = standing?.calendarScope === undefined ? undefined : standing.id;
  const expiredId = hidden && standing.leaving ? standing.id : undefined;
  const { gone, presented } = slot;
  useLayoutEffect(() => {
    if (calendarId !== undefined) presented(calendarId);
  }, [calendarId, presented]);
  useLayoutEffect(() => {
    if (expiredId !== undefined) gone(expiredId);
  }, [expiredId, gone]);

  return (
    <>
      {notices.map((notice) => (
        <Dismissible key={notice.id} notice={notice} />
      ))}
      {standing && !hidden ? <Standing key={standing.id} standing={standing} gone={gone} /> : null}
    </>
  );
}

function Dismissible({ notice }: { notice: SlotReport }) {
  const press = notice.press;
  return press ? (
    <Report kind="why" why="" act={{ label: press.label, onPress: press.onPress }}>
      {notice.message}
    </Report>
  ) : null;
}

function Standing({
  standing,
  gone,
}: {
  standing: NonNullable<ReportSlotApi["state"]["standing"]>;
  gone: ReportSlotApi["gone"];
}) {
  if (standing.kind === "why") return <Dismissible notice={standing} />;
  const common = { leaving: standing.leaving, onGone: () => gone(standing.id) };
  const undo =
    standing.kind === "undo" &&
    !standing.dismissed &&
    standing.press &&
    (!standing.leaving || standing.undoDuringFade)
      ? standing.press
      : undefined;
  return (
    <Report
      {...common}
      line={standing.line}
      multiline={standing.multiline}
      undo={undo && standing.leaving ? { ...undo, keyHint: undefined } : undo}
    >
      {standing.message}
    </Report>
  );
}
