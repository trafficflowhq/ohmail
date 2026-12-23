import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import en from "../messages/en.json";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
const ORIGIN = "https://app.ohmail.test";
const API = `${ORIGIN}/api`;

it("lets me read the private mail warning and tap Connect with Host and ports still open on my phone", async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/join-mailbox-page.tsx"],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    write: false,
    outdir: "out",
    alias: { "next-intl": resolve("apps/webapp/test/editor-feel/intl-shim.mjs") },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_API_BASE": '"/api"',
      "process.env.NEXT_PUBLIC_OHMAIL_FLAVOR": '"selfhost"',
    },
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const incomingConsent: boolean[] = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = route.request().url();
      if (url === `${ORIGIN}/join`) return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
          <link rel="stylesheet" href="/page.css"><body class="mo-canvas app-body today">
          <div id="app" style="display:contents"></div><script type="module" src="/page.js"></script>`,
      });
      if (url === `${ORIGIN}/page.css` || url === `${ORIGIN}/page.js`) {
        const ext = url.endsWith(".css") ? ".css" : ".js";
        return route.fulfill({
          contentType: ext === ".css" ? "text/css" : "application/javascript",
          body: bundle.outputFiles.find((file) => file.path.endsWith(ext))!.text,
        });
      }
      if (url === `${API}/auth/session`) return route.fulfill({ json: {
        user: {
          userId: "u1", accountId: "a1", email: "reader@example.test", displayName: "Reader", emailVerified: true,
          twofaEnrolled: { webauthn: true, totp: false, recoveryCodes: true },
        },
        scope: "full",
      } });
      if (url === `${API}/mailboxes` && route.request().method() === "POST") {
        const input = route.request().postDataJSON();
        incomingConsent.push(input.imap.allowInsecure === true);
        const transport = incomingConsent.length === 1 ? "imap" : "smtp";
        return route.fulfill({ status: 422, json: { error: {
          code: "mailbox_probe_failed",
          details: { reason: "tls", transport, tls: { kind: "tls_unavailable", plaintext: "offered" } },
        } } });
      }
      if (url === `${API}/mailboxes`) return route.fulfill({ json: { items: [] } });
      return route.fulfill({ json: {} });
    });

    await page.goto(`${ORIGIN}/join`);
    await page.getByRole("button", { name: en.providerPicker.otherShort }).tap({ timeout: 8000 });
    await page.getByText(en.join.manualPorts, { exact: true }).tap();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForFunction(
        (phone) => (document.documentElement.dataset.device === "phone") === phone,
        width === 390,
        { timeout: 5000 },
      );
      const language = page.locator(".way-language");
      const setup = page.locator("[data-page-form-progress]");
      await language.waitFor({ timeout: 5000 });
      const switchBox = await language.boundingBox();
      const menuBox = await setup.boundingBox();
      expect(switchBox).not.toBeNull();
      expect(menuBox).not.toBeNull();
      expect(switchBox!.x + switchBox!.width).toBeLessThanOrEqual(menuBox!.x);
      if (width === 390) {
        const back = await page.locator("[data-page-form-back] button").boundingBox();
        expect(back).not.toBeNull();
        expect(back!.x + back!.width).toBeLessThanOrEqual(switchBox!.x);
      }
    }
    const address = page.getByLabel(en.join.mailboxAddress, { exact: true });
    const password = page.getByLabel(en.join.appPasswordLabel, { exact: true });
    await address.fill("reader@example.test");
    await password.fill("fixture-password");
    await page.getByLabel(en.join.imapHost, { exact: true }).fill("mail.home.arpa");
    await page.getByLabel(en.join.smtpHost, { exact: true }).fill("smtp.home.arpa");
    expect(await page.locator(".oh-fieldpair").first().evaluate((el) => getComputedStyle(el).alignItems)).toBe("center");
    const connect = page.getByRole("button", { name: en.join.manualConnect, exact: true });
    const reachable = (el: Element): boolean => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [y + 2, y + height - 2].every((at) => el.contains(document.elementFromPoint(x + width / 2, at)));
    };
    /* Under a keyboard the field typed in comes clear of the press at the foot. */
    const outgoing = page.getByLabel(en.join.smtpHost, { exact: true });
    await outgoing.focus();
    await page.setViewportSize({ width: 390, height: 520 });
    await page.waitForFunction((label) => {
      const el = document.activeElement!;
      const { x, width, bottom } = el.getBoundingClientRect();
      return document.querySelector(`label[for="${el.id}"]`)?.textContent === label
        && el === document.elementFromPoint(x + width / 2, bottom - 2);
    }, en.join.smtpHost, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await connect.tap({ timeout: 5000 });
    /* The reason stands whole over the press, and the press stands with it. */
    const refusal = page.getByRole("alert");
    await refusal.waitFor({ timeout: 5000 });
    await page.waitForTimeout(100);
    expect(await refusal.evaluate(reachable), "the reason lies under the foot").toBe(true);
    expect(await connect.evaluate(reachable)).toBe(true);
    /* It begins where the form does, its sign beside its first line: also at the largest text (`shell/text-size.ts`). */
    for (const zoom of ["1", "1.5"]) {
      const [form, sign, words] = await refusal.evaluate((el, size) => {
        document.documentElement.style.zoom = size;
        return [document.querySelector("[data-page-form-sentence]")!, ...el.children].map((part) => part.getBoundingClientRect().toJSON());
      }, zoom);
      expect(Math.abs(sign.x - form.x), "the reason stands away from the form").toBeLessThanOrEqual(4);
      expect(words.top, `the sign alone on its line at ${zoom}`).toBeLessThan(sign.bottom);
    }
    await page.evaluate(() => { document.documentElement.style.zoom = ""; });
    await page.getByRole("switch", { name: en.mailboxes.insecureConsentLabel, exact: true }).tap({ timeout: 5000 });

    // Scroll all the way down before checking what the footer actually lets a finger reach.
    const body = page.getByRole("main").locator(".oh-page-body");
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const capture = process.env.OHMAIL_SETUP_SCREENSHOT;
    if (capture) await page.screenshot({
      path: capture,
      animations: "disabled",
      style: "input, input::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; }",
    });
    expect(await connect.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);
    await connect.tap({ timeout: 3000 });
    await page.getByRole("switch", { name: en.mailboxes.insecureConsentLabelSmtp, exact: true }).waitFor({ timeout: 5000 });
    expect(incomingConsent).toEqual([false, true]);
    expect(await page.getByLabel(en.join.imapHost, { exact: true }).isVisible()).toBe(true);
    expect(await page.getByRole("link", { name: en.join.signIn, exact: true }).count()).toBe(0);
  } finally {
    await browser.close();
  }
}, 60_000);
