import { describe, expect, it } from "vitest";

import { providerRefusal } from "../src/adapters/imap-history.js";

describe("providerRefusal with a connection limit wording", () => {
  it("pauses for the plain alert wording", () => {
    expect(
      providerRefusal({ serverResponseCode: "ALERT", responseText: "Connection limit exceeded" }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it("pauses for the folded bye-reason wording", () => {
    expect(
      providerRefusal({ code: "NoConnection", reason: "IMAP connection\tlimit exceeded." }),
    ).toEqual({ wait: 900_000, alert: true });
  });

  it.each(["SMTP connection limit exceeded", "No connection limit exceeded"])("stays silent for %s", (responseText) => {
    expect(providerRefusal({ serverResponseCode: "ALERT", responseText })).toBeUndefined();
  });

  it("stays silent when the limit is only reported as increased", () => {
    expect(
      providerRefusal({ serverResponseCode: "ALERT", responseText: "Connection limit increased" }),
    ).toBeUndefined();
  });
});