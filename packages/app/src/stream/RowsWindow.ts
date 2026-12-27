/**
 * The windowed rows list's window: which rows are drawn, where the waterline sits, and how a staged row scrolls into
 * view. Kept apart from StreamList so that file stays under its line limit.
 */
import type { RefObject } from "react";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useStagedRowReveal } from "@ohmail/app-logic/ohbox";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { cursorRowOf } from "../place-list/ListColumn.js";
import { useStreamStaged } from "./StreamAbove.js";

export function useRowsWindow(model: StreamModel, rowsRef: RefObject<HTMLDivElement | null>, line: number) {
  const cursor = model.openId === null ? -1 : model.items.findIndex((item) => item.id === model.openId);
  const slot = cursor + (line === 1 && cursor >= model.freshCount ? 1 : 0);
  const win = useListWindow({
    scrollerRef: rowsRef,
    count: model.items.length + line,
    slotOf: (id) => {
      const at = model.items.findIndex((item) => item.id === id);
      return at >= model.freshCount ? at + line : at;
    },
    cursor: model.openId === null ? undefined : { id: model.openId, index: slot },
    listKey: useQuickState(model.place).words,
  });
  useStagedRowReveal(useStreamStaged(), rowsRef, cursorRowOf, (id) => {
    const index = model.items.findIndex((item) => item.id === id);
    if (index >= 0) win.scrollTo(index >= model.freshCount ? index + line : index);
  });
  return win;
}
