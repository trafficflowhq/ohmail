import { expect, it, vi } from "vitest";
import { consentVia } from "../../src/consent/consent-wire.js";
import { askForReports } from "../../src/doors/onboarding.js";

it("keeps the previous server's wire untouched and records each explicit answer", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ dormancyDays: 60 }));
  const wire = consentVia(fetch, true);
  expect((await wire.state()).faultReports).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe("/consent");
  for (const choice of [false, true]) {
    fetch.mockResolvedValueOnce(Response.json({ faultReports: choice, faultReportsAsked: true }));
    await wire.setFaultReports!(choice);
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
      faultReports: choice,
      faultReportsAsked: true,
    });
  }
});
it("only asks at the end of a new account's first setup", () => {
  expect(askForReports("run", null, false)).toBe(true);
  expect(askForReports("run", null, undefined)).toBe(false);
  expect(askForReports("run", null, true)).toBe(false);
  expect(askForReports("again", null, false)).toBe(false);
  expect(askForReports("add", null, false)).toBe(false);
  expect(askForReports("run", "finished", false)).toBe(false);
});
