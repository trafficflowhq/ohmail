import { chromium, webkit, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";
import en from "../../messages/en.json";

let js: string;
let css: string;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: [resolve(__dirname, "web-page/entry.tsx")],
    bundle: true,
    minify: true,
    write: false,
    outdir: "out",
    jsx: "automatic",
    format: "esm",
    alias: { "next-intl": resolve(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: {
      ".woff": "dataurl",
      ".woff2": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    banner: { js: "window.process={env:{}};" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_API_BASE": '"/api"',
      "process.env.NEXT_PUBLIC_OHMAIL_FLAVOR": '"selfhost"',
    },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
});

async function open(page: Page, hello?: Promise<void>) {
  const accountId = "reader",
    iso = new Date().toISOString(),
    address = ["reader", "example.invalid"].join("@");
  const replies: Record<string, unknown> = {
    "/hello": {
      product: "ohmail",
      flavor: "selfhost",
      needsSetup: false,
      features: { staging: false, ai: false, pairing: false, calendar: true },
    },
    "/auth/session": {
      scope: "full",
      user: {
        userId: "reader",
        accountId,
        email: address,
        displayName: "Mail Reader",
        emailVerified: true,
        twofaEnrolled: { webauthn: true, totp: false, recoveryCodes: true },
      },
    },
    "/mailboxes": {
      items: [
        {
          id: "mail",
          address,
          status: "connected",
          initialImportCompletedAt: iso,
          lastSyncAt: iso,
          organizerRole: "organizer",
          organizeConsentedAt: iso,
        },
      ],
    },
    "/account/access": { metered: false },
    "/consent": { seedConfirmedAt: iso, dormancyDays: 60, themeFace: null, onboardingCompletedAt: iso },
    "/calendar/settings": { enabledAt: null, unconfigured: true },
    "/sync/snapshot": { asOfSeq: 0, nextCursor: null, changes: [] },
    "/sync": {
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "start",
      hasMore: false,
      serverTime: iso,
    },
  };
  await page.route("**/*", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><link rel="stylesheet" href="/page.css"><div id="app"></div><script type="module" src="/page.js"></script>',
      });
    if (path === "/page.js") return route.fulfill({ contentType: "application/javascript", body: js });
    if (path === "/page.css") return route.fulfill({ contentType: "text/css", body: css });
    if (path === "/auth/refresh") return route.fulfill({ status: 204 });
    if (path === "/hello") await hello;
    return route.fulfill({ json: replies[path] ?? {}, headers: { "X-Ohmail-Account": accountId } });
  });
  await page.goto("https://mail.invalid/");
  const account = page.getByRole("button", { name: /Mail Reader/ }).first();
  await account.waitFor({ timeout: 8000 });
  return account;
}

for (const engine of [chromium, webkit]) {
  it(
    engine.name() + " keeps a Calendar destination chosen during startup",
    async () => {
      const browser = await engine.launch();
      const hello = Promise.withResolvers<void>();
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await open(page, hello.promise);
        await page.evaluate(() => {
          location.hash = "#/cal/week";
        });
        await page.evaluate(
          () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
        hello.resolve();
        expect(await page.evaluate(() => location.hash)).toBe("#/cal/week");
        await page.getByRole("region", { name: "Calendar", exact: true }).waitFor({ timeout: 5000 });
      } finally {
        hello.resolve();
        await browser.close();
      }
    },
    30000,
  );

  it(
    engine.name() + " opens Mailboxes within the desktop budget and allows manual setup without discovery",
    async () => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(6000);
        const requests: string[] = [];
        page.on("request", (request) => {
          if (request.url().endsWith("/mailboxes/discover")) requests.push(request.method());
        });
        const account = await open(page);
        await page
          .getByText(/Nothing in your Ohbox/)
          .first()
          .waitFor();
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
            ),
        );
        const elapsed = await account.evaluate(
          (button) =>
            new Promise<number>((done) => {
              button.addEventListener(
                "click",
                () => {
                  const start = performance.now();
                  requestAnimationFrame(function frame() {
                    const visible = [...document.querySelectorAll("button")].some(
                      (b) => b.textContent?.includes("Add a mailbox") && b.offsetWidth,
                    );
                    if (visible || performance.now() - start > 3000) done(performance.now() - start);
                    else requestAnimationFrame(frame);
                  });
                },
                { once: true },
              );
              (button as HTMLElement).click();
            }),
        );
        console.log(engine.name(), "Mailboxes ms", Math.round(elapsed));
        expect.soft(elapsed).toBeLessThan(300);
        await page.getByRole("button", { name: "Add a mailbox" }).first().click();
        await page
          .getByRole("button", { name: /Other.*IMAP/ })
          .first()
          .click();
        const field = page.getByLabel(en.join.mailboxAddress, { exact: true });
        await field.fill(["mail", "unknown.invalid"].join("@"));
        await field.blur();
        await page.getByLabel(en.join.appPasswordLabel, { exact: true }).focus();
        expect(requests).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}
