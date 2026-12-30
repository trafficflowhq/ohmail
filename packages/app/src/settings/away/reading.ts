import type { HostWires } from "../../host/index.js";
import type { AwayReading, AwayRow, AwayRules } from "./model.js";

type AwayWire = Exclude<HostWires["away"], "none">;
export type AwayResponderWire = Awaited<ReturnType<AwayWire["state"]>>;

/** How often, and how many times, the form asks whether a change that travels was answered. */
export const ASKED_POLL_MS = 20_000;
export const ASKED_POLL_MAX = 12;

/** A row as the server answered it; a server one release older answers no scope, which reads as the default. */
function rowOf(wire: Omit<AwayResponderWire, "updatedAt">, rules: AwayRules): AwayRow {
  return {
    enabled: wire.enabled,
    body: wire.body,
    startsAt: wire.startsAt,
    endsAt: wire.endsAt,
    audience: wire.audience,
    throttle: wire.throttle,
    piles: wire.piles ?? [...rules.defaults],
  };
}

/** One answer as the form reads it: the responder in force, and how the last change stands. */
export function readingOf(wire: AwayResponderWire, rules: AwayRules): AwayReading {
  const { change } = wire;
  return {
    row: rowOf(wire, rules),
    at: wire.updatedAt,
    refused: change?.state === "refused" ? { holder: change.holder, refusal: change.refusal } : null,
    waits: change === undefined ? null : change.state === "asked",
    asked: wire.asked ? rowOf(wire.asked, rules) : null,
  };
}
