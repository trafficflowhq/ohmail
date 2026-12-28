/**
 * A phone formatter that refuses the device's own bare offset ("+05:30") must not break the day key
 * and the clock reading: the offset is applied by hand through UTC, and the platform never hears
 * that zone name. A named zone keeps the platform's own answer at the same instant.
 */
import { describe, expect, it, vi } from "vitest";
import { clockTimeAt, dayKeyAt } from "../../src/calendar/spans/format.js";
import { readerZones } from "../../src/calendar/spans/days.js";

const realZoneOptions = new Intl.DateTimeFormat().resolvedOptions();
const RealFormat = Intl.DateTimeFormat;

/** Run a body while the device claims the offset zone and the platform refuses that spelling. */
function inRefusedZone(run: () => void) {
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockImplementation(
      () => ({ ...realZoneOptions, timeZone: "+05:30" }) as Intl.ResolvedDateTimeFormatOptions,
    );
  const proxy = new Proxy(RealFormat, {
    construct(target, args, newTarget) {
      const options = args[1] as Intl.DateTimeFormatOptions | undefined;
      if (options?.timeZone === "+05:30") throw new RangeError("the platform refuses this zone");
      return Reflect.construct(target, args, newTarget);
    },
  });
  Intl.DateTimeFormat = proxy as typeof Intl.DateTimeFormat;
  try {
    run();
  } finally {
    Intl.DateTimeFormat = RealFormat;
    spy.mockRestore();
    readerZones();
  }
}

describe("the day key and the clock under a refused device offset", () => {
  it("writes the next day and the shifted clock at the device offset", () => {
    inRefusedZone(() => {
      const at = Date.UTC(2026, 11, 28, 20, 15);
      expect(dayKeyAt(at, "+05:30")).toBe("2026-12-29");
      expect(clockTimeAt(at, "+05:30")).toBe("01:45");
    });
  });

  it("keeps a named zone on the platform's own rules", () => {
    inRefusedZone(() => {
      const at = Date.UTC(2026, 11, 28, 20, 15);
      expect(dayKeyAt(at, "Europe/Zurich")).toBe("2026-12-28");
      expect(clockTimeAt(at, "Europe/Zurich")).toBe("21:15");
    });
  });
});
