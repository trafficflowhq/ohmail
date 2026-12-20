import { expect, it } from "vitest";
import account from "../messages/account.de.json";
import accountSubscription from "../messages/account-subscription.de.json";
import doors from "../messages/doors.de.json";
import mailboxes from "../messages/mailboxes.de.json";
import reader from "../messages/reader.de.json";
import screener from "../messages/screener.de.json";
import trash from "../messages/trash.de.json";

/** A button that tries the same thing again says so in one wording, wherever it stands. */
it("German: every button that tries again says „Erneut versuchen“", () => {
  expect([
    account.devices.retry,
    accountSubscription.accountSubscription.retry,
    doors.join.codesRetry,
    doors.setup.retry,
    mailboxes.onboarding.resumeRetry,
    reader.body.kept.tryAgain,
    screener.screener.junkRetry,
    trash.trash.liveRetry,
  ]).toEqual(Array(8).fill("Erneut versuchen"));
});
