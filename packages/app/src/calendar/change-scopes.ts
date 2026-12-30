import {
  parseRRule,
  type CalendarConnectionRecord,
  type CalendarEventRecord,
} from "@ohmail/app-logic/calendar";
import type { CalendarChangeScope } from "@ohmail/wire";

/** What a change of a series may reach. Dates listed one by one keep their times; a series called off has only its standing days. */
export function changeScopes(
  record: CalendarEventRecord,
  connection: CalendarConnectionRecord | undefined,
  moves: boolean,
): readonly CalendarChangeScope["kind"][] {
  const { rules, added } = record.repeat ?? { rules: [], added: [] };
  if (record.status === "cancelled") return ["occurrence"];
  if (added.length > 0 && connection?.provider === "caldav" && rules.length <= 1)
    return moves ? ["occurrence"] : ["occurrence", "record"];
  if (added.length > 0 || rules.length !== 1 || !parseRRule(rules[0]!)) return ["record"];
  /* The days from one on are named by its moment, and a series at a bare clock time has none. */
  return record.start.kind === "floating" ? ["occurrence", "record"] : ["occurrence", "following", "record"];
}
