/**
 * HISTORY'S LIST: every letter, newest first, the place it is in on its row, the count in the head. While the
 * mirror is owed it says so; with the server's store silent, the device's recent mail stands under that sentence.
 * The month rail at the list's right edge steps through its time (`months.ts` lays it out for the room).
 */
import { useListFind } from "../place-list/QuickFind.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useHistoryModel, type HistoryModel, type HistoryMonth } from "@ohmail/app-logic/history";
import { Empty, RefusalLine, Seg } from "@ohmail/ui/base";
import { ListHead, MonthRail, ReadSquares, type SquareKind } from "@ohmail/ui/mail";
import type { ThreadMark } from "@ohmail/client-engine";
import { SquaresRoomContext, useSquaresRoom, useSquaresRun } from "../ohbox/squares-run.js";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { LetterRows, ListColumn, ListMenu } from "../place-list/index.js";
import { useLocale, useText } from "../text/index.js";
import { monthAt, railOf, yearsOf } from "./months.js";
import "./history.css";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { unreadIdsOf } from "../place-list/mark-all-read.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection } from "../place-list/use-row-selection.js";

function useMonthPicker(...args: Parameters<typeof useMonthScroll>) {
  const { months } = args[1];
  const go = useMonthScroll(...args);
  return (id: string, keyboard = false): void => {
    const month = monthAt(months, id);
    const destination = months.find((entry) => entry.month === month);
    if (destination) go(destination, keyboard);
  };
}

export function HistoryList({ plan }: PaneProps) {
  const model = useHistoryModel();
  const t = useText("history");
  const locale = useLocale();
  const { months } = model;
  const localScroller = useRef<HTMLDivElement>(null);
  const scroller = model.windowed?.scroller ?? localScroller;
  const windowed = model.windowed;
  const find = useListFind("history", model.count ?? model.list.rows.length, plan.device === "phone");
  const squareRoom = useSquaresRoom(scroller);
  const selection = useMailRowSelection(model.list.rows, model.list.verbs, model.list.cursor);
  const contact = useRowContact();
  /* The month on show: the one pressed, else the one the list's top stands in. */
  const [at, setAt] = useState<string | null>(null);
  const shown = months.some((m) => m.month === at) ? at : (months[0]?.month ?? null);
  /* The unfolded phone's list is too narrow for a rail beside its rows: there the years stand in the head. */
  const inHead = plan.device === "fold" && plan.pose === null;
  const byFinger = plan.pointer === "coarse";
  const rail = useMemo(
    () => railOf(months, shown, { years: byFinger, locale, undated: t("railUndated") }),
    [months, shown, byFinger, locale, t],
  );
  const pick = useMonthPicker(scroller, model, at, setAt);
  const years = yearsOf(months);
  const head = (
    <ListHead
      title={t("title")}
      hot={model.list.rows.some((m) => m.unread)}
      lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      /* Where the store does not answer, the device's mail stands and is not every letter owned: no count. */
      count={
        model.count !== undefined && (model.count > 0 || windowed !== undefined) && !model.store.down
          ? t("metaCount", { count: model.count })
          : undefined
      }
      aside={<ListMenu label={t("list.menu")} mail unread={unreadIdsOf(model.list.rows)} />}
      below={
        <>
          {find.field}
          {inHead && years.length > 0 ? (
            <Seg
              label={t("year")}
              options={years.map((year) => ({ value: `y:${year}`, label: year }))}
              value={`y:${shown?.slice(0, 4) ?? ""}`}
              onChange={pick}
            />
          ) : null}
        </>
      }
    />
  );
  return (
    <ListColumn
      head={<div className="history-head">{head}</div>}
      plan={plan}
      showEdges
      cursor={model.list.cursor}
      foot={<MailSelectionFoot selection={selection} verbs={model.list.verbs} />}
      scrollerRef={scroller}
      manualScrollAnchor={windowed !== undefined}
    >
      {model.store.down ? (
        <RefusalLine way={{ label: t("storeRetry"), onPress: model.store.retry }}>
          {t("storeUnavailable")}
        </RefusalLine>
      ) : null}
      <MonthRail
        spaced
        label={byFinger ? t("year") : t("month")}
        entries={inHead ? [] : rail.entries}
        current={rail.current}
        onPick={pick}
      >
        {model.list.rows.length > 0 || windowed?.slots.length ? (
          <SquaresRoomContext.Provider value={squareRoom}>
            <LetterRows
              verbs={model.list.verbs}
              selection={selection}
              contact={contact}
              label={t("title")}
              rows={model.list.rows}
              windowed={
                windowed && {
                  start: windowed.window.start,
                  total: windowed.total,
                  top: windowed.window.padTop,
                  bottom: windowed.window.padBottom,
                  rowHeight: windowed.window.rowHeight,
                  slots: windowed.slots,
                }
              }
              cursor={model.list.cursor}
              press={model.list.press}
              stamp={model.stamp}
              file={t("row.file")}
              who={(m) => m.from.name ?? m.from.address}
              where={model.placeOf}
              squares={(m) => {
                const marks = model.conversationMarks?.get(m.id);
                return marks ? <HistorySquares marks={marks} /> : undefined;
              }}
              spoken={(m) => (m.unread ? t("row.unread") : t("row.read"))}
            />
          </SquaresRoomContext.Provider>
        ) : null}
        {model.loading ? <Empty label={t("loading")} /> : null}
        {find.tail}
        {!find.filtering && model.empty ? <Empty label={t("emptyTitle")} /> : null}
      </MonthRail>
      {contact.card}
    </ListColumn>
  );
}

const SQUARE: Record<ThreadMark, SquareKind> = { read: "seen", unread: "unseen", mine: "own" };

function HistorySquares({ marks }: { readonly marks: readonly ThreadMark[] }) {
  const t = useText("ohbox");
  const run = useSquaresRun(marks.length, -1);
  if (run === null) return null;
  return (
    <ReadSquares
      axis="row"
      squares={marks.map((mark) => SQUARE[mark])}
      run={run}
      label={t("row.marks", {
        count: marks.length,
        unread: marks.filter((mark) => mark === "unread").length,
      })}
    />
  );
}

/** Keep the rail's target while its page and measured row heights settle. Hand scrolling releases it. */
function useMonthScroll(
  scroller: RefObject<HTMLDivElement | null>,
  model: HistoryModel,
  current: string | null,
  setAt: (month: string | null) => void,
) {
  const pin = useRef<{ slot: number; keyboard: boolean } | null>(null);
  const { months, windowed } = model;
  const readTop = useCallback(
    (box: HTMLElement): void => {
      const top = box.getBoundingClientRect().top + 0.5;
      const rows = [...box.querySelectorAll<HTMLElement>(".oh-row[data-id]")];
      const at = rows.findIndex((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top <= top && rect.bottom > top;
      });
      const row = rows[at];
      if (!row) return;
      const slot = row.dataset.index === undefined ? at : Number(row.dataset.index);
      const month = months.find((entry) => slot >= entry.start && slot < entry.start + entry.count);
      // During a search transition, scheduling even the same month can repeat the layout pass.
      if (month && month.month !== current) setAt(month.month);
    },
    [months, current, setAt],
  );
  const move = (box: HTMLElement, offset: number): void => {
    const before = box.scrollTop;
    box.scrollTop = offset;
    if (box.scrollTop !== before) box.dispatchEvent(new Event("scroll"));
  };

  useLayoutEffect(() => {
    const box = scroller.current;
    const target = pin.current;
    if (!box || !windowed) return;
    if (!target) {
      readTop(box);
      return;
    }
    const folded = box.querySelector<HTMLElement>(`[data-folded-row][data-index="${target.slot}"]`);
    const row = folded
      ? [...box.querySelectorAll<HTMLElement>(".oh-row[data-index]")].find(
          (candidate) => Number(candidate.dataset.index) > target.slot,
        )
      : box.querySelector<HTMLElement>(`.oh-row[data-index="${target.slot}"]`);
    if (!row) {
      windowed.window.scrollTo(target.slot);
      return;
    }
    const drift = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (Math.abs(drift) >= 1) move(box, box.scrollTop + drift);
    if (target.keyboard && row.dataset.id) {
      target.keyboard = false;
      model.list.walk.select(row.dataset.id);
      row.querySelector<HTMLElement>(".oh-row-open")?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    const box = scroller.current;
    if (!box || months.length < 2) return;
    let frame = 0;
    const release = (): void => {
      pin.current = null;
    };
    const look = (): void => {
      frame = 0;
      if (pin.current === null) readTop(box);
    };
    const onScroll = (): void => {
      if (frame === 0) frame = requestAnimationFrame(look);
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    for (const event of ["wheel", "touchstart", "pointerdown"])
      box.addEventListener(event, release, { passive: true });
    box.ownerDocument.addEventListener("keydown", release, true);
    return () => {
      box.removeEventListener("scroll", onScroll);
      for (const event of ["wheel", "touchstart", "pointerdown"]) box.removeEventListener(event, release);
      box.ownerDocument.removeEventListener("keydown", release, true);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [scroller, months, readTop]);

  return (month: HistoryMonth, keyboard: boolean): void => {
    const box = scroller.current;
    if (!box) return;
    setAt(month.month);
    pin.current = { slot: month.start, keyboard };
    if (windowed) {
      windowed.jump(month.start);
      windowed.window.scrollTo(month.start);
    } else {
      const row = box.querySelectorAll<HTMLElement>(".oh-row[data-id]")[month.start];
      row?.scrollIntoView({ block: "start" });
      if (keyboard && row?.dataset.id) {
        model.list.walk.select(row.dataset.id);
        row.querySelector<HTMLElement>(".oh-row-open")?.focus({ preventScroll: true });
      }
    }
  };
}
