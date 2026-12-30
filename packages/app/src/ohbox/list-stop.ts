import type { useOhboxModel } from "@ohmail/app-logic/ohbox";
import { useListStop } from "../place-list/list-stop.js";

/** Up to which row each group is drawn, and the one tab stop over all of them: a row scrolled away takes no Tab. */
export function useOhboxStop(model: ReturnType<typeof useOhboxModel>, end: number) {
  const newTo = Math.min(model.newTo, Math.max(0, end - model.newBase));
  const prevTo = Math.min(model.prevTo, Math.max(0, end - model.prevBase));
  const drawn = [
    ...model.groupedResurfaced,
    ...model.groupedNew.slice(model.newFrom, newTo),
    ...model.groupedPrev.slice(model.prevFrom, prevTo),
  ];
  const stopKey = useListStop(
    drawn.map((row) => row.key),
    drawn.find((row) => model.rowOpen(row))?.key ?? null,
  );
  return { newTo, prevTo, stopKey };
}
