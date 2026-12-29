import { expect, it } from "vitest";
import app from "../../../packages/app/messages/mailboxes.en.json" with { type: "json" };
import appDe from "../../../packages/app/messages/mailboxes.de.json" with { type: "json" };
import screener from "../../../packages/app/messages/screener.en.json" with { type: "json" };
import screenerDe from "../../../packages/app/messages/screener.de.json" with { type: "json" };
import web from "../messages/en.json" with { type: "json" };
import webDe from "../messages/de.json" with { type: "json" };

/** The setup names the folder a new one, and the mailbox's own Junk stays as it is: one word for each. */
it("the setup calls the spam place what the Screener calls it", () => {
  expect(app.onboarding.mapQuarantine).toBe(screener.screener.segSpam);
  expect(web.onboarding.mapQuarantine).toBe(app.onboarding.mapQuarantine);
  expect(appDe.onboarding.mapQuarantine).toBe(screenerDe.screener.segSpam);
  expect(webDe.onboarding.mapQuarantine).toBe(appDe.onboarding.mapQuarantine);
});
