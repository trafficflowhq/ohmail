/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { json, type Server } from "../account/account-harness";
import { storeMessage, timelineOf } from "../_store-fixture";
import {
  ACCOUNT, act, closeMailPage, ISO, MAILBOX, mountMailPage, prepareMailPage, scopedSyncResponse, tick,
} from "../fixtures/mounted-mail-page";

// Loaded here, after the fixture set the build's address and before the first case, so no case's limit pays for a cold load.
await import("../../app/(product)/mailbox/CloudShell");
await import("../../app/(product)/providers");

const READER = {
  ...MAILBOX, organizerRole: "reader", organizeConsentedAt: null, organizerChecked: true,
};

const folderWhole = {
  baselineAt: null, dormancyDays: 60, scope: "all_time", source: "unread", holder: null,
};

afterEach(closeMailPage);

async function press(button: HTMLElement) {
  await act(async () => { button.click(); });
  await tick(0);
}

it.each([
  { name: "a mailbox window", byMailbox: { [READER.id]: folderWhole } },
  { name: "only an account window", byMailbox: undefined },
])("previews older unread mail in History with $name", async ({ byMailbox }) => {
  const ages = [30, 109, 430];
  const letters = ages.map((days, index) =>
    storeMessage(index, new Date(Date.parse(ISO) - days * 86_400_000).toISOString(), {
      accountId: ACCOUNT, unread: true,
    }));
  const route = "GET /api/screener/unscreened/count";
  const server: Server = await prepareMailPage({
    "GET /api/mailboxes": () => json({ items: [READER] }),
    "GET /api/consent": () => scopedSyncResponse({
      seedConfirmedAt: ISO, onboardingCompletedAt: ISO, dormancyDays: 60,
      screeningBaselineAt: null, screeningByMailbox: byMailbox,
    }),
    "GET /api/messages/timeline": () => scopedSyncResponse(timelineOf(letters)),
    "GET /api/sync": () => scopedSyncResponse({
      changes: {
        creates: letters.map((entity, i) => ({
          type: "message", id: entity.id, entity, op: "create", seq: i + 1, updatedAt: ISO,
        })),
        updates: [], moves: [], deletes: [],
      },
      cursor: "c1", hasMore: false, serverTime: ISO,
    }),
    [route]: () => {
      const query = new URL(server.on(route).at(-1)!.url, "http://localhost").searchParams;
      const days = query.get("scope") === "all_time" ? Infinity : Number(query.get("dormancyDays"));
      const count = ages.filter((age) => age <= days).length;
      return json({ letters: count, senders: count, total: count, complete: true, mirrored: true });
    },
  });
  const page = await mountMailPage();
  await act(async () => {
    window.location.hash = `#/first-run/again?mailbox=${READER.id}`;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  // The setup is loaded when it is asked for: a module still on its way draws an empty stage.
  await act(async () => { await vi.dynamicImportSettled(); });
  await tick(0);
  const stage = within(page.getByRole("dialog", { name: en.frame.landmark.stage }));
  const historyCount = () => stage.getByText(en.onboarding.countHistory).parentElement?.textContent;
  const pick = async (current: string, next: string) => {
    await press(stage.getByRole("button", { name: current }));
    await press(stage.getByRole("menuitemradio", { name: next }));
  };

  await pick(en.onboarding.windowYear, en.onboarding.win90);
  expect(server.on("GET /api/messages/timeline").length).toBeGreaterThan(0);
  expect(historyCount()).toBe(`2${en.onboarding.countHistory}`);
  await pick(en.onboarding.win90, en.onboarding.win180);
  expect(historyCount()).toBe(`1${en.onboarding.countHistory}`);
  await pick(en.onboarding.win180, en.onboarding.winAll);
  expect(historyCount()).toBe(`0${en.onboarding.countHistory}`);
  await pick(en.onboarding.windowEverything, en.onboarding.win90);
  expect(historyCount()).toBe(`2${en.onboarding.countHistory}`);
});
