import { useEffect, useState } from "react";
import { cssViewport } from "@ohmail/app-logic/geometry";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";

/** Draw one screen plus both group headings first. Keep the remaining slots in the scroll range. */
export function useFirstScreen({ win, listScrollerRef }: OhboxListModel, coldPhone: boolean) {
  const [painted, setPainted] = useState(false);
  const first = coldPhone && !painted && win.start === 0 && win.end > 0;
  useEffect(() => {
    if (first) return afterPaint(listScrollerRef.current, () => setPainted(true));
  }, [first, listScrollerRef]);
  const height = first ? cssViewport().height : 0;
  const end = height ? Math.min(win.end, Math.ceil(height / win.rowHeight) + 2) : win.end;
  const below = end === win.end ? win.padBottom : win.padBottom + win.offsetOf(win.end) - win.offsetOf(end);
  return { end, below };
}
