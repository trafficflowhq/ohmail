import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { chromium } from "@playwright/test";
import { afterEach, expect, it, vi } from "vitest";
import { MailboxOpening } from "../app/(product)/mailbox/MailboxOpening";
import { useText } from "@ohmail/app/text";

let forwarded: Headers;
vi.mock("next/headers", () => ({ headers: async () => forwarded }));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }));
vi.mock("../app/(product)/providers", () => ({
  AppearanceBoot: () => null, ProductStyles: () => null, DeferredProductStyles: () => null,
  Providers: ({ children }: { children: ReactNode }) => children,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function RailControl() {
  const t = useText("rail");
  return <button>{t("settings")}</button>;
}

it("opens a fresh browser in the account language before any client effect", async () => {
  const origin = "https://mail.example";
  vi.stubEnv("NEXT_PUBLIC_OHMAIL_FLAVOR", "selfhost");
  vi.stubEnv("OHMAIL_INTERNAL_API_ORIGIN", origin);
  vi.stubEnv("NEXT_PUBLIC_DEMO", "0");
  const { middleware } = await import("../middleware");
  const { default: layout } = await import("../app/(product)/layout");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ locale: "de" });
    const context = page.context();
    await context.addCookies([{ name: "__Host-tf_session", value: "a".repeat(32), url: origin, secure: true }]);
    let session = { accountId: "first", locale: "de" as string | null };
    vi.stubGlobal("fetch", async () => Response.json({
      user: { userId: "reader", accountId: session.accountId }, scope: "full", locale: session.locale,
    }));
    await page.route(origin + "/", async (route) => {
      const headers = await route.request().allHeaders();
      headers["x-ohmail-first-page-locale"] = "en";
      const response = await middleware(new NextRequest(origin, { headers }));
      forwarded = new Headers();
      response.headers.forEach((value, name) => {
        const prefix = "x-middleware-request-";
        if (name.startsWith(prefix)) forwarded.set(name.slice(prefix.length), value);
      });
      const children = <><MailboxOpening serverFrame immediate /><RailControl /></>;
      const body = renderToStaticMarkup(await layout({ children }));
      await route.fulfill({ contentType: "text/html", body });
    });
    async function open() {
      await page.goto(origin);
      expect(forwarded.get("x-ohmail-first-page")).toBe("now");
      return page.evaluate(() => [document.documentElement.lang, document.querySelector("button")?.innerText]);
    }
    expect(await open()).toEqual(["de", "Einstellungen"]);
    expect(await page.locator("body").innerText()).toContain("Neu laden");
    await context.addCookies([{ name: "ohmail.locale", value: "de", url: origin }]);
    session.locale = null;
    expect(await open()).toEqual(["de", "Einstellungen"]);
    session = { accountId: "second", locale: "en" };
    expect(await open()).toEqual(["en", "Settings"]);
  } finally {
    await browser.close();
  }
});
