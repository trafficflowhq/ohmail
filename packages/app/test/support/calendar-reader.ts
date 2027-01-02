import type { OhmailEngine } from "@ohmail/client-engine";

/** The calendar fixtures serve their records separately and have no mail to read. */
export function calendarReader(version: () => number): ReturnType<OhmailEngine["read"]> {
  return {
    get: () => undefined,
    list: () => [],
    entries: () => [],
    version,
    stampOf: version,
    stampExcept: version,
  };
}
