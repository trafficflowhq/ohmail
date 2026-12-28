/**
 * THE LIST FIRST, THE LETTER AFTER, IN EVERY PLACE. A press or a key that names another letter moves the list's
 * cursor in the press's own frame; the reading column follows it in React's deferred work, which a newer key
 * interrupts and starts over with the newest letter. Until then the column keeps the frame it was drawn in (the
 * reader's own `useFrame()` included), so the press's frame does not draw it at all.
 *
 * A column that comes up with the letter (a phone's letter over its list) is drawn with it at once: there is no
 * earlier letter to keep standing.
 */
import { useContext, useDeferredValue, useLayoutEffect, useMemo, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { isTypingTarget } from "@ohmail/app-logic/keys";
import { ListMeetingContext } from "@ohmail/app-logic/reading";
import { isComposingKey } from "@ohmail/ui/base";
import { FrameContext } from "./commands.js";
import { useFrameElement } from "./FrameRoot.js";
import type { PaneProps } from "./contract.js";

/** A letter shortcut can need the reader in the same keypress that commits the list cursor. */
function canActOnLetter(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented ||
    isComposingKey(event) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    isTypingTarget(event.target)
  )
    return false;
  const key = event.key?.toLowerCase() ?? "";
  return key === "backspace" || key === "delete" || (/^[a-z]$/.test(key) && key !== "j" && key !== "k");
}

export function DeferredReading({
  pane,
  holds,
  Reading,
}: {
  pane: PaneProps;
  /** The place gives its reading column the keys whatever is open. */
  holds: boolean;
  Reading: ComponentType<PaneProps>;
}) {
  const root = useFrameElement();
  const liveFrame = useContext(FrameContext);
  // Keep a passed preview with its visit until the reader changes letters. Otherwise it briefly
  // loses the list's rest timer and requests embedded pictures as though it had been opened.
  const liveMeeting = useContext(ListMeetingContext);
  const live = useMemo(
    () => ({ route: pane.route, frame: liveFrame, meeting: liveMeeting }),
    [pane.route, liveFrame, liveMeeting],
  );
  const deferred = useDeferredValue(live);
  const [pressedRoute, setPressedRoute] = useState<PaneProps["route"] | null>(null);
  const caughtUp = live === deferred;
  if (pressedRoute !== null && (caughtUp || pressedRoute !== pane.route)) setPressedRoute(null);
  const { route, frame, meeting } = pressedRoute === pane.route ? live : deferred;
  useLayoutEffect(() => {
    if (route === pane.route) return;
    const doc = root?.current?.ownerDocument;
    if (!doc) return;
    const catchUp = (event: KeyboardEvent) => {
      if (canActOnLetter(event)) flushSync(() => setPressedRoute(pane.route));
    };
    // The window capture flushes staging first. The document's key registry then reads the new reader.
    doc.addEventListener("keydown", catchUp, true);
    return () => doc.removeEventListener("keydown", catchUp, true);
  }, [root, route, pane.route]);
  const { plan } = pane;
  const keysHere = holds || route.open !== null;
  const reading = useMemo(
    () => <Reading route={route} plan={plan} keysHere={keysHere} />,
    [Reading, route, plan, keysHere],
  );
  return (
    <FrameContext.Provider value={frame}>
      <ListMeetingContext.Provider value={route === pane.route ? liveMeeting : meeting}>
        {reading}
      </ListMeetingContext.Provider>
    </FrameContext.Provider>
  );
}
