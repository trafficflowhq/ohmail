"use client";

/**
 * THE APP TIMES ITSELF, from the frame's first draw: the startup marks, the three interaction percentiles and the frame
 * sampler, reported every five minutes (`ui-vitals.ts` carries the reasoning). Always on, no flag: an instrument that
 * has to be turned on is one that was off during the incident. Moved from the old shell as it stood
 * (`AppShell.tsx`: `useUiVitals()`, and the mark of a usable list).
 *
 * "COLD START TO A USABLE LIST", the budget's own measure, marked once: MAIL ON SCREEN, not a completed drain.
 * `pulled` is the mirror's own row count, so the first draw holding mail marks; an EMPTY mailbox still owes a drain
 * before "nothing here" is a fact, and `settled` is that case, which keeps a new account markable. `markStartup` takes
 * the first answer, so a mount again cannot overwrite a cold figure.
 */
import { useContext, useEffect } from "react";
import { CheckingSavedList } from "@ohmail/app-logic/session";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { markStartup, useUiVitals } from "@ohmail/app-logic/session/ui-vitals";
import { useFrameElement } from "../../frame/FrameRoot.js";
import { useFrame } from "../../frame/index.js";
import { listenForWriting } from "../../write/rich-entry.js";
import { warmViews } from "./warm-views.js";

export function useStartupMarks(): void {
  useUiVitals();
  const { pulled, state: mailState } = useMailState();
  const { host, route } = useFrame();
  const holding = useContext(CheckingSavedList);
  const frame = useFrameElement();
  useEffect(() => {
    if (frame?.current) return listenForWriting(frame.current);
  }, [frame]);
  const usable = pulled > 0 || mailState.settled;
  useEffect(() => {
    if (holding && route.place === "ohbox") return;
    if (!usable) return;
    markStartup("listUsable");
    const root = frame?.current;
    const win = root?.ownerDocument.defaultView;
    if (!win || !root) return;
    win.dispatchEvent(new Event("ohmailListUsable"));
    return warmViews(win, host, root);
  }, [frame, host, usable, holding, route.place]);
}
