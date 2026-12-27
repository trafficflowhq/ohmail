import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal with the protocol named in the connection refusal", () => {
  it("pauses for an IMAP-named connection limit on both channels", () => {
    expect(
      providerRefusal({
        serverResponseCode: "ALERT",
        responseText: "Too many simultaneous IMAP connections (Failure)",
      }),
    ).toEqual({ wait: 900_000, alert: true });
    expect(providerRefusal({ code: "NoConnection", reason: "Too many IMAP connections" })).toEqual({
      wait: 900_000,
      alert: true,
    });
  });

  it("stays silent for a refusal that names a different protocol", () => {
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText: "Too many SMTP connections" })).toBeUndefined();
  });
});