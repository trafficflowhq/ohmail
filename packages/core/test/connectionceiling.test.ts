import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal with a per-user connection ceiling", () => {
  it("pauses for the per-user wording on the alert channel", () => {
    expect(
      providerRefusal({
        serverResponseCode: "ALERT",
        responseText: "Maximum number of connections per user exceeded",
      }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("pauses for the concurrent wording on the bye-reason channel", () => {
    expect(
      providerRefusal({ code: "NoConnection", reason: "Maximum number of concurrent connections exceeded" }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("stays silent when the ceiling is only reported as increased", () => {
    expect(
      providerRefusal({
        serverResponseCode: "ALERT",
        responseText: "Maximum number of connections per user increased",
      }),
    ).toBeUndefined();
  });
});