/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
import { within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { json, session } from "./account/account-harness";
import { NEAR } from "./account/storage-fixtures";
import { closeMailPage, mountMailPage, prepareMailPage } from "./fixtures/mounted-mail-page";

const WITHHELD = {
  ...NEAR, usedBytes: NEAR.limitBytes - 1, card: "full", emptyingNow: true,
  keptFrom: "2026-01", emptiedForSpace: 4, withheldOnArrival: 2,
};

afterEach(closeMailPage);

describe.each([
  { locale: "en", messages: en, head: "Your storage is full", line: "Some letters’ text stays on your mail server." },
  { locale: "de", messages: de, head: "Dein Speicher ist voll", line: "Der Text einiger Nachrichten bleibt auf deinem Mailserver." },
] as const)("trial storage in $locale", ({ locale, messages, head, line }) => {
  it("explains text withheld on arrival and still offers the plan change", async () => {
    await prepareMailPage({
      "GET /api/account/access": () => json({
        metered: true, access: "open", canAddMailbox: true, mailboxes: 2, aiEnabled: true,
        lifecycle: { state: "trialing", closedReason: null, trialEndsAt: null, graceUntil: null },
        storage: WITHHELD,
      }),
      "GET /api/auth/session": () => json(session()),
    });
    const page = await mountMailPage(false, locale);
    const storage = within(page.getByRole("region", { name: messages.settings.storage }));
    expect(storage.getByRole("status").textContent).toContain(head);
    expect(storage.getByText(line)).toBeTruthy();
    expect(storage.getByRole("button", { name: messages.settings.storageChangePlan })).toBeTruthy();
  });
});
