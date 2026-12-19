/** @vitest-environment jsdom */
import { settleFirstPaint } from "../_first-paint.js";
import { within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import en from "../../messages/en.json";
import { json } from "../account/account-harness";
import {
  act, closeMailPage, ISO, MAILBOX, mountMailPage, prepareMailPage, tick,
} from "../fixtures/mounted-mail-page";

const READER = {
  ...MAILBOX, createdAt: ISO, organizerRole: "reader", organizeConsentedAt: null, organizerChecked: true,
};

const consent = () => json({
  seedConfirmedAt: ISO, onboardingCompletedAt: ISO, dormancyDays: 60,
});

afterEach(closeMailPage);

async function press(button: HTMLElement) {
  await act(async () => { button.click(); });
  await tick(0);
}

it("names the mailbox that the Ohbox setup prompt will organize before asking for consent", async () => {
  const second = { ...READER, id: "mb_2", address: "second@example.invalid" };
  await prepareMailPage({
    "GET /api/mailboxes": () => json({ items: [READER, second] }),
    "GET /api/consent": () => consent(),
  });
  const page = await mountMailPage();
  await press(page.getByRole("button", { name: en.ohbox.organizingNotice.setup }));
  await settleFirstPaint();
  const stage = within(page.getByRole("dialog", { name: en.frame.landmark.stage }));

  expect((stage.getByRole("button", { name: en.onboarding.agree }) as HTMLButtonElement).disabled).toBe(false);
  expect(stage.getByText(READER.address, { exact: true })).toBeTruthy();
  expect(stage.queryByText(second.address, { exact: true })).toBeNull();
});
