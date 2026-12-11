import { chromium } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { DemoNotificationsPane } from "../app/(product)/demo/DemoSettings.js";
import settings from "../../../packages/app/messages/settings.en.json";
let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => browser?.close());

const demoNotificationFixture = vi.hoisted(() => ({
  channels: [{ id: "screener", enabled: true }],
  vipLabel: "VIP",
  vips: ["Ada"],
  learnedSuggestion: {
    text: "Add Ada to VIP?",
    target: "Ada",
    acceptedToast: "Added.",
    dismissedToast: "Dismissed.",
  },
}));
vi.mock("@ohmail/app-logic/reader", () => ({ useMirror: () => ({ mirror: { get: () => demoNotificationFixture } }) }));
vi.mock("@ohmail/app/frame", () => ({ useReport: () => () => {} }));


it.each(["light", "dark"])(
  "hides a duplicate VIP suggestion and sets the privacy note apart in %s mode",
  async (scheme) => {
    const html = renderToStaticMarkup(
      <TextProvider locale="en" messages={settings as unknown as Messages} timeZone="UTC">
        <div className="oh-root">
          <DemoNotificationsPane />
        </div>
      </TextProvider>,
    );
    const page = await browser!.newPage({ viewport: { width: 1440, height: 800 } });
    try {
      await page.setContent(`<!doctype html><html data-theme="${scheme}"><body>${html}</body></html>`);
      expect(await page.getByText("Ada", { exact: true }).count()).toBe(1);
      expect(await page.getByText(demoNotificationFixture.learnedSuggestion.text).count()).toBe(0);
      const privacy = page.getByText(settings.settings.notificationPrivacy, { exact: true });
      expect(await privacy.evaluate((node) => node.closest(".oh-settingssheet") === null)).toBe(true);
    } finally {
      await page.close();
    }
  },
);
