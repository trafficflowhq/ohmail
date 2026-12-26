import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal on concurrent-connection warnings", () => {
  it("pauses fifteen minutes for the concurrent wording on both channels", () => {
    expect(
      providerRefusal({ serverResponseCode: "ALERT", responseText: "Too many concurrent connections" }),
    ).toEqual({ wait: 900_000, alert: true });
    expect(
      providerRefusal({ code: "NoConnection", reason: "Too many CONCURRENT\tconnections" }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("leaves the concurrent wording alone without the alert gate", () => {
    expect(
      providerRefusal({ serverResponseCode: "NO", responseText: "Too many concurrent connections" }),
    ).toBeUndefined();
  });
});