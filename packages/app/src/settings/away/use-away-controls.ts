import { useSettingsStamp } from "@ohmail/app-logic/consent";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useEffect, useRef, useState } from "react";
import type { HostAddress } from "../../host/device.js";
import type { AwayWire } from "../../host/index.js";
import { AWAY_START, awayNews, awayStep, type AwayEvent, type AwayRules, type AwayState } from "./model.js";
import { ASKED_POLL_MAX, ASKED_POLL_MS, readingOf } from "./reading.js";
import { useAwayLeave } from "./use-away-leave.js";
import { useAwayRefresh } from "./use-away-refresh.js";

/**
 * The form's reads and its save, the same on every host. Answers count in the order they were asked for, so a late one
 * never takes back what a newer read or a save said; and while a change travels the form asks until it is answered.
 */
export function useAwayControls(wire: AwayWire | null, rules: AwayRules, address: HostAddress) {
  const [state, setState] = useState<AwayState>(AWAY_START);
  const held = useRef(state);
  const step = useStableCallback((event: AwayEvent): void => {
    held.current = awayStep(held.current, event, rules);
    setState(held.current);
  });
  /* The opening of the form an answer belongs to; none while it is closed. */
  const open = useRef<object | null>(null);
  const asked = useRef(0);
  const heard = useRef(0);

  const ask = useStableCallback(
    (read: (wire: AwayWire) => ReturnType<AwayWire["state"]> = (w) => w.state()): void => {
      if (!wire) return;
      const here = open.current;
      const turn = ++asked.current;
      void read(wire).then(
        (answer) => {
          if (here === null || open.current !== here || turn < heard.current || held.current.pending) return;
          heard.current = turn;
          const reading = readingOf(answer, rules);
          if (held.current.saved === null) step({ kind: "loaded", ...reading });
          else if (awayNews(held.current, reading)) step({ kind: "heard", ...reading });
        },
        () => {
          // The last good row stays until the next read.
          if (here !== null && open.current === here && held.current.saved === null)
            step({ kind: "unreadable" });
        },
      );
    },
  );
  useEffect(() => {
    if (!wire) return;
    open.current = {};
    ask((w) => w.initialState?.() ?? w.state());
    return () => {
      open.current = null;
    };
  }, [wire, ask]);

  const stamp = useSettingsStamp();
  const before = useRef(stamp);
  useEffect(() => {
    if (before.current === stamp) return;
    before.current = stamp;
    if (held.current.saved) ask();
  }, [stamp, ask]);
  const refresh = useAwayRefresh(wire !== null, held, ask);

  const travelling = state.travels && !state.pending;
  useEffect(() => {
    if (!wire || !travelling) return;
    let left = ASKED_POLL_MAX;
    const timer = setInterval(() => {
      if (refresh() && --left === 0) clearInterval(timer);
    }, ASKED_POLL_MS);
    return () => clearInterval(timer);
  }, [wire, travelling, state.asked, refresh]);

  const drop = () => step({ kind: "discard" });
  const save = (): void => {
    const here = open.current;
    if (!wire || here === null || held.current.pending) return;
    step({ kind: "save", now: Date.now() });
    const { sending: row } = held.current;
    if (row === null) return;
    void wire.save({ ...row, piles: row.piles as Parameters<AwayWire["save"]>[0]["piles"] }).then(
      (echo) => {
        if (open.current !== here) return;
        heard.current = ++asked.current;
        step({ kind: "echoed", travelled: echo.pending === true, ...readingOf(echo, rules) });
      },
      () => {
        if (open.current === here) step({ kind: "refusedWrite" });
      },
    );
  };
  const leave = useAwayLeave(address, state, rules, drop, save);
  return { state, step, leave, drop, save };
}
