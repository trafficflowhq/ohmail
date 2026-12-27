import { describe, expect, it } from "vitest";

import { MAX_PROVIDER_WAIT_MS, providerRefusal } from "../src/adapters/imap-history.js";

describe("server connection ceiling refusals", () => {
  it("reads a per-user ceiling ALERT as a provider refusal", () => {
    expect(
      providerRefusal({
        serverResponseCode: "ALERT",
        responseText:
          "Maximum number of connections from user+IP exceeded (mail_max_userip_connections=10)",
      }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("reads the same ceiling behind NoConnection as a provider refusal", () => {
    expect(
      providerRefusal({
        code: "NoConnection",
        reason: "Maximum number of connections from user exceeded",
      }),
    ).toEqual({ wait: MAX_PROVIDER_WAIT_MS, alert: true });
  });

  it("leaves a raised-but-not-exceeded ceiling alone", () => {
    expect(
      providerRefusal({
        serverResponseCode: "ALERT",
        responseText: "Maximum number of connections from user increased",
      }),
    ).toBeUndefined();
  });
});