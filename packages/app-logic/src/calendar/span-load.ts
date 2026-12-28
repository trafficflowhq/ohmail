/**
 * THE PORT'S SPAN LOAD, WRAPPED: a read that finished with no appointments still appends the span the engine held,
 * so the port publishes once for it — no store version moves on an empty read, and a view memoizing its edge on
 * the version would otherwise go on asking for the same days.
 */
import type { CalendarPort } from "./port.js";

export function spanLoadOf(
  askLoad: CalendarPort["load"],
  held: CalendarPort["held"],
  publish: () => void,
): CalendarPort["load"] {
  if (askLoad === "none") return askLoad;
  const ask = askLoad;
  return async (span) => {
    const before = held().loaded.length;
    const done = await ask(span);
    if (done && held().loaded.length > before) publish();
    return done;
  };
}
