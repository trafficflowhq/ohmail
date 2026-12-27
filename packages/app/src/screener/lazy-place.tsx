import { useEffect, useState } from "react";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import { scheduleFirstDerivation } from "@ohmail/app-logic/session/first-paint";
import { useFrameElement } from "../frame/FrameRoot.js";
import { lazyView } from "../frame/lazy-view.js";
import type { ScreenerSegment } from "./contract.js";
import { screenerPlaceWith } from "./registration.js";

type Views = typeof import("./views.js");
let pending: Promise<Views> | undefined;

function views() {
  return (pending ??= import("./views.js").catch((error: unknown) => {
    pending = undefined;
    throw error;
  }));
}

/* One download carries both columns: whichever asked for it, a try again included, hands it to the other too. */
async function column<K extends "ScreenerList" | "ScreenerReading">(name: K) {
  const { [name]: view } = await views();
  prepare();
  return { default: view };
}
const List = lazyView(() => column("ScreenerList"));
const Reading = lazyView(() => column("ScreenerReading"));

function prepare() {
  void List.preload().catch(() => {});
  void Reading.preload().catch(() => {});
}

export const lazyScreenerPlace = screenerPlaceWith(List, Reading, prepare);

/** The hidden rows use the same code as a visit. Start it only after the first list paints. */
export function IdlePrimer({ usable, active }: { usable: boolean; active: ScreenerSegment | null }) {
  const frame = useFrameElement();
  const [Primer, setPrimer] = useState<Views["ScreenerPrimer"]>();
  useEffect(() => {
    if (!usable || Primer) return;
    let stopped = false;
    let cancelIdle: (() => void) | undefined;
    const cancelPaint = afterPaint(frame?.current ?? null, () => {
      cancelIdle = scheduleFirstDerivation(() => {
        prepare();
        void views().then(
          ({ ScreenerPrimer }) => {
            if (!stopped) setPrimer(() => ScreenerPrimer);
          },
          () => {},
        );
      });
    });
    return () => {
      stopped = true;
      cancelPaint();
      cancelIdle?.();
    };
  }, [frame, usable, Primer]);
  return Primer ? <Primer active={active} /> : null;
}
