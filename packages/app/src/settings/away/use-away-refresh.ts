import { ConsentContext } from "@ohmail/app-logic/consent";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useContext, useEffect, useRef, type RefObject } from "react";
import { useFrameElement } from "../../frame/FrameRoot.js";
import { useFrame } from "../../frame/index.js";
import { sameRow, type AwayEvent, type AwayRow, type AwayState } from "./model.js";
import { refusalOf, type AwayResponderWire } from "./watch-applied.js";

/** Re-read the visible pane. A local save or a newer read always wins the race. */
export function useAwayRefresh(
  wire: { state(): Promise<AwayResponderWire> } | null,
  held: RefObject<AwayState>,
  rowOf: (answer: AwayResponderWire) => AwayRow,
  step: (event: AwayEvent) => void,
) {
  const { engine } = useFrame().host;
  const frame = useFrameElement();
  const consent = useContext(ConsentContext);
  const stamp = consent && "settingsStamp" in consent ? consent.settingsStamp : undefined;
  const previous = useRef(stamp);
  const serial = useRef(0);
  const invalidate = useStableCallback(() => ++serial.current);
  const refresh = useStableCallback(() => {
    const { saved, pending, outcome } = held.current;
    if (!wire || !saved || pending || outcome?.kind === "asked" || frame?.current?.ownerDocument.hidden)
      return;
    const read = invalidate();
    void wire.state().then(
      (answer) => {
        if (serial.current !== read || held.current.saved !== saved || held.current.pending) return;
        const row = rowOf(answer);
        if (!sameRow(row, saved)) step({ kind: "heard", row, refused: refusalOf(answer) });
      },
      () => {}, // Keep the last good row until the next refresh.
    );
  });
  useEffect(() => {
    if (stamp !== previous.current) refresh();
    previous.current = stamp;
  }, [stamp, refresh]);
  useEffect(() => {
    const doc = frame?.current?.ownerDocument;
    if (!wire || !doc) return;
    doc.defaultView?.addEventListener("focus", refresh);
    doc.addEventListener("visibilitychange", refresh);
    return () => {
      invalidate();
      doc.defaultView?.removeEventListener("focus", refresh);
      doc.removeEventListener("visibilitychange", refresh);
    };
  }, [wire, refresh, frame, invalidate]);
  useEffect(() => {
    // Hosts without a settings stamp still publish successful account syncs.
    if (!wire || stamp != null || !("drainsCompleted" in engine)) return;
    let drains = engine.drainsCompleted();
    const sequence = () => engine.read().entries("settings")[0]?.seq;
    let settings = sequence();
    return engine.subscribe(() => {
      const next = engine.drainsCompleted();
      if (next === drains) return;
      drains = next;
      // An ordinary save already returned the current row. Empty polls must not
      // start another watcher after that receipt. Focus still revalidates it.
      const before = settings;
      settings = sequence();
      if (held.current.outcome?.kind !== "saved" || settings !== before) refresh();
    });
  }, [engine, wire, stamp, held, refresh]);
}
