/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { json } from "./account/account-harness";
import {
  act, closeMailPage, ISO, MAILBOX, mountMailPage, prepareMailPage, scopedSyncResponse, tick,
} from "./fixtures/mounted-mail-page";

const fresh = {
  ...MAILBOX, createdAt: ISO, organizerRole: "reader", organizeConsentedAt: null, organizerChecked: true,
};
const holder = { kind: "local", name: "Workshop computer", since: ISO };
const missing = {
  baselineAt: null, dormancyDays: 60, scope: "all_time", source: "unread", holder: null,
};

afterEach(closeMailPage);

const consent = (screeningByMailbox: Record<string, unknown>) => scopedSyncResponse({
  seedConfirmedAt: ISO, onboardingCompletedAt: ISO, dormancyDays: 60, screeningByMailbox,
});

async function openWaiting() {
  const page = await mountMailPage();
  await act(async () => { page.getByRole("button", { name: /^Screener\b/ }).click(); });
  await tick(1_000);
  const messages = within(page.getByRole("region", { name: "Messages" }));
  /* The view is code of its own: its import takes real time, as long as the machine needs. */
  await vi.waitFor(async () => {
    await tick(50);
    expect(messages.getByRole("heading", { name: "Screener" })).toBeTruthy();
  }, 10_000);
  await tick(1_000);
  return messages;
}

function windowNotice(messages: Awaited<ReturnType<typeof openWaiting>>) {
  return messages.queryAllByRole("status").find((status) =>
    status.textContent?.includes(en.screener.place.windowNotice.title),
  );
}

it("explains that screening is off without blaming missing settings", async () => {
  await prepareMailPage({
    "GET /api/screener": () => scopedSyncResponse({ items: [], total: 0, nextCursor: null }),
    "GET /api/mailboxes": () => json({ items: [fresh] }),
    "GET /api/consent": () => consent({ [fresh.id]: missing }),
  });
  const messages = await openWaiting();

  expect(messages.getByText(en.screener.notYetWhy)).toBeTruthy();
  expect(messages.getByRole("button", { name: en.screener.notYetPress })).toBeTruthy();
  expect(windowNotice(messages)).toBeUndefined();
});

it.each([false, true])("names the organizer whose settings are missing with another reader connected = %s", async (anotherReader) => {
  const held = {
    ...fresh, displayName: "Workshop", id: "mb_2", address: "second@example.invalid", organizerState: "held", organizedBy: holder,
  };
  await prepareMailPage({
    "GET /api/screener": () => scopedSyncResponse({ items: [], total: 0, nextCursor: null }),
    "GET /api/mailboxes": () => json({ items: anotherReader ? [fresh, held] : [held] }),
    "GET /api/consent": () => consent({ ...(anotherReader ? { [fresh.id]: missing } : {}), [held.id]: { ...missing, holder } }),
  });
  const messages = await openWaiting();

  if (anotherReader) {
    expect(windowNotice(messages)?.textContent).toContain(
      en.screener.place.windowNotice.unreadMailbox.replace("{holder}", holder.name).replace("{mailbox}", held.displayName),
    );
    return;
  }
  expect(windowNotice(messages)?.textContent)
    .toContain(en.screener.place.windowNotice.unread.replace("{holder}", holder.name));
});
