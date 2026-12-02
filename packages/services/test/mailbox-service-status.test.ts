import { describe, expect, it } from "vitest";
import { serviceStatusOf, type OrganizerStandingFact } from "../src/mailbox-service.js";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const at = (hhmm: string): string => `2026-12-01T${hhmm}:00.000Z`;
const standing = (over: Partial<OrganizerStandingFact> = {}): OrganizerStandingFact => ({
  behind: true,
  since: at("09:00"),
  lastCycleAt: at("09:00"),
  stoppedAt: null,
  ...over,
});

describe("account-level mailbox service status", () => {
  it("says nothing where the deployment cannot tell", () => {
    expect(serviceStatusOf(null, NOW)).toBeNull();
  });

  it("is fine while the worker fetches, whatever an old surrender says", () => {
    expect(serviceStatusOf(standing({ behind: false, stoppedAt: at("09:40") }), NOW)).toEqual({
      state: "ok", since: null, until: null,
    });
  });

  it("stays quiet during a short pause", () => {
    expect(serviceStatusOf(standing({ since: at("09:55") }), NOW)).toEqual({
      state: "ok", since: at("09:55"), until: null,
    });
  });

  it("calls a stop the worker made on purpose an update, its start and end read from that one instant", () => {
    expect(serviceStatusOf(standing({ since: at("09:38"), stoppedAt: at("09:40") }), NOW)).toEqual({
      state: "updating", since: at("09:40"), until: at("10:40"),
    });
  });

  it("keeps an update silent for its first ten minutes", () => {
    expect(serviceStatusOf(standing({ since: at("09:54"), stoppedAt: at("09:55") }), NOW)?.state).toBe("ok");
    expect(serviceStatusOf(standing({ since: at("09:49"), stoppedAt: at("09:50") }), NOW)?.state).toBe("updating");
  });

  it("caps the update: a worker that has not come back within the hour is a fault, said as one", () => {
    const capped = serviceStatusOf(standing({ since: at("08:58"), stoppedAt: at("09:00") }), NOW);
    expect(capped).toEqual({ state: "delayed", since: at("08:58"), until: null });
    // The end never moves with the clock: one minute before the cap it is still the start plus the cap.
    expect(serviceStatusOf(standing({ since: at("08:59"), stoppedAt: at("09:01") }), NOW)).toEqual({
      state: "updating", since: at("09:01"), until: at("10:01"),
    });
  });

  it("a crash is never an update: no surrender, so the backlog's words stand", () => {
    expect(serviceStatusOf(standing({ since: at("09:45") }), NOW)?.state).toBe("catching_up");
    expect(serviceStatusOf(standing({ since: at("08:59") }), NOW)?.state).toBe("delayed");
  });

  it("does not believe a surrender from the future or one it cannot read", () => {
    expect(serviceStatusOf(standing({ since: at("09:45"), stoppedAt: at("10:30") }), NOW)?.state).toBe("catching_up");
    expect(serviceStatusOf(standing({ since: at("09:45"), stoppedAt: "soon" }), NOW)?.state).toBe("catching_up");
  });
});
