/**
 * WHAT THIS INSTALL HAS FOR A MODEL, as the gate holds it for Settings and the Screener's suggest control. Asked when
 * the standalone door opens and again each time its engine starts serving. At first setup the engine is still coming
 * up when the door opens, so a read it cannot answer yet is asked again a few times, and then once on each focus of
 * the window until one lands: the control says it is checking until then, and never stays there for good.
 *
 * `null` means "not on this door, or not known yet": only the standalone door has a model of its own, and on it an
 * engine that answers "not here" has not served the door yet. The setter is the pane's echo: a key saved in Settings
 * or the first run is live everywhere without another read.
 */
import { useEffect, useState } from "react";
import { readAiStatus, type LocalAiStatus } from "./local-ai.js";

/** The waits before each further read after one found nothing: about half a minute in all. */
export const AI_STATUS_RETRY_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000];

export function useLocalAiStatus(
  door: "local" | "cloud" | null,
  serving: boolean,
  read: () => Promise<LocalAiStatus | null> = readAiStatus,
): [LocalAiStatus | null, (ai: LocalAiStatus | null) => void] {
  const [ai, setAi] = useState<LocalAiStatus | null>(null);
  useEffect(() => {
    if (door !== "local") {
      setAi(null);
      return;
    }
    let over = false;
    let landed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (retry: number | null): void => {
      if (over || landed) return;
      const again = () => {
        if (over || landed || retry === null || retry >= AI_STATUS_RETRY_MS.length) return;
        timer = setTimeout(() => ask(retry + 1), AI_STATUS_RETRY_MS[retry]);
      };
      void read().then((next) => {
        if (over || landed) return;
        if (next === null) return again();
        landed = true;
        clearTimeout(timer);
        setAi(next);
      }, again);
    };
    ask(0);
    const onFocus = () => {
      if (!landed && !over) ask(null);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      over = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [door, serving, read]);
  return [ai, setAi];
}
