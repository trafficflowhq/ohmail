/**
 * HISTORY'S LIST: every letter, newest first, the place it is in on its row, the count in the head. While the
 * mirror is owed it says so; with the server's store silent, the device's recent mail stands under that sentence.
 * The month rail at the list's right edge steps through its time (`months.ts` lays it out for the room).
 */
import { useListFind } from "../place-list/QuickFind.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useHistoryModel, type HistoryModel, type HistoryMonth } from "@ohmail/app-logic/history";
import { plainWheel } from "@ohmail/app-logic/keys";
import { cssRect, Empty, RefusalLine, Seg } from "@ohmail/ui/base";
import { ListHead, MonthRail } from "@ohmail/ui/mail";
import { SquaresRoomContext, useSquaresRoom } from "../ohbox/squares-run.js";
import { ConversationSquares } from "../place-list/ConversationSquares.js";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { LetterRows, ListColumn, ListMenu } from "../place-list/index.js";
import { drawnOf } from "../place-list/WindowRows.js";
import { useLocale, useText } from "../text/index.js";
import { monthAt, railOf, yearsOf } from "./months.js";
import "./history.css";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { unreadIdsOf } from "../place-list/mark-all-read.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection } from "../place-list/use-row-selection.js";
import { keepsPositionKey } from "../keys/modifier-keys.js";

function useMonthPicker(...args: Parameters<typeof useMonthScroll>) {
  const { months } = args[1];
  const go = useMonthScroll(...args);
  return (id: string, keyboard = false): void => {
    const month = monthAt(months, id);
    const destination = months.find((entry) => entry.month === month);
    if (destination) go(destination, keyboard);
  };
}

export function HistoryList({ plan, route }: PaneProps) {
  const model = useHistoryModel();
  const t = useText("history");
  const locale = useLocale();
  const { months } = model;
  const localScroller = useRef<HTMLDivElement>(null);
  const scroller = model.windowed?.scroller ?? localScroller;
  const windowed = model.windowed;
  const find = useListFind("history", model.count ?? model.list.rows.length, plan.device === "phone");
  const squareRoom = useSquaresRoom(scroller);
  const selection = useMailRowSelection(model.list, { plan, route });
  const contact = useRowContact();
  /* The month on show: the one pressed (null is the undated selection), else the list's top. Undefined: no read yet. */
  /* A press commits even where the month stands: a new object re-renders, so the pending pick is carried out. */
  const [position, setPosition] = useState<{ month: string | null }>();
  const at = position?.month;
  const setAt = useCallback((month: string | null): void => setPosition({ month }), []);
  const shown = at !== undefined && months.some((m) => m.month === at) ? at : (months[0]?.month ?? null);
  /* The unfolded phone's list is too narrow for a rail beside its rows: there the years stand in the head. */
  const inHead = plan.device === "fold" && plan.pose === null;
  const byFinger = plan.pointer === "coarse";
  const rail = useMemo(
    () => railOf(months, shown, { years: byFinger, locale, undated: t("railUndated") }),
    [months, shown, byFinger, locale, t],
  );
  const pick = useMonthPicker(scroller, model, at, setAt);
  const years = yearsOf(months);
  const unread = model.unreadIds ?? unreadIdsOf(model.list.rows);
  const head = (
    <ListHead
      title={t("title")}
      hot={unread.length > 0}
      lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
      /* Where the store does not answer, the device's mail stands and is not every letter owned: no count. */
      count={
        model.count !== undefined && (model.count > 0 || windowed !== undefined) && !model.store.down
          ? t("metaCount", { count: model.count })
          : undefined
      }
      aside={<ListMenu label={t("list.menu")} mail unread={unread} />}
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
              rows={windowed?.slots ?? model.list.rows}
              drawn={windowed && drawnOf(windowed.window, windowed.total)}
              rowHeight={windowed?.window.rowHeight}
              cursor={model.list.cursor}
              press={model.list.press}
              stamp={model.stamp}
              file={t("row.file")}
              where={model.placeOf}
              squares={(m) => {
                const marks = model.conversationMarks?.get(m.id);
                return marks ? <ConversationSquares marks={marks} /> : undefined;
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

/** Keep the rail's target while its page and measured row heights settle. Hand scrolling releases it. */
function useMonthScroll(
  scroller: RefObject<HTMLDivElement | null>,
  model: HistoryModel,
  current: string | null | undefined,
  setAt: (month: string | null) => void,
) {
  const pin = useRef<{ month: string | null; keyboard: boolean } | null>(null);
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
    // The slot is not kept: new mail may shift the months. Resolve the month by name, each time.
    const entry = months.find((candidate) => candidate.month === target.month);
    if (!entry) {
      pin.current = null;
      return;
    }
    const folded = box.querySelector<HTMLElement>(`[data-folded-row][data-index="${entry.start}"]`);
    const row = folded
      ? [...box.querySelectorAll<HTMLElement>(".oh-row[data-index]")].find(
          (candidate) => Number(candidate.dataset.index) > entry.start,
        )
      : box.querySelector<HTMLElement>(`.oh-row[data-index="${entry.start}"]`);
    if (!row) {
      windowed.window.scrollTo(entry.start);
      return;
    }
    const drift = cssRect(row).top - cssRect(box).top;
    if (Math.abs(drift) >= 1) move(box, box.scrollTop + drift);
    if (target.keyboard && row.dataset.id) {
      target.keyboard = false;
      model.list.walk.select(row.dataset.id);
      row.querySelector<HTMLElement>(".oh-row-open")?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    const box = scroller.current;
    if (!box || months.length === 0) return;
    let frame = 0;
    const release = (): void => {
      pin.current = null;
    };
    // A modifier or a zoom chord does not move the place: the pin must stand through it.
    const onKey = (e: KeyboardEvent): void => {
      if (!keepsPositionKey(e)) release();
    };
    const look = (): void => {
      frame = 0;
      if (pin.current === null) readTop(box);
    };
    const onScroll = (): void => {
      if (frame === 0) frame = requestAnimationFrame(look);
    };
    // A plain wheel is the person's own scroll; a Ctrl zoom chord must not release the pin.
    const onWheel = (e: WheelEvent): void => {
      if (plainWheel(e)) release();
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    box.addEventListener("wheel", onWheel, { passive: true });
    for (const event of ["touchstart", "pointerdown"])
      box.addEventListener(event, release, { passive: true });
    box.ownerDocument.addEventListener("keydown", onKey, true);
    return () => {
      box.removeEventListener("scroll", onScroll);
      box.removeEventListener("wheel", onWheel);
      for (const event of ["touchstart", "pointerdown"]) box.removeEventListener(event, release);
      box.ownerDocument.removeEventListener("keydown", onKey, true);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [scroller, months, readTop]);

  return (month: HistoryMonth, keyboard: boolean): void => {
    const box = scroller.current;
    if (!box) return;
    setAt(month.month);
    pin.current = { month: month.month, keyboard };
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
