/**
 * RESUMED SETUP IS A REAL STAGE, not an empty mail client. The browser entry waits for the account's live answers,
 * then shows the setup-resume card while the mailbox step is being restored. Capture the card in both app languages
 * at the desktop and phone widths used by the product.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JoinPage, type JoinDoor, type JoinState } from "../../src/doors/join/index.js";
import { TextProvider } from "../../src/text/index.js";
import doorsDe from "../../messages/doors.de.json" with { type: "json" };
import doorsEn from "../../messages/doors.en.json" with { type: "json" };
import mailboxesDe from "../../messages/mailboxes.de.json" with { type: "json" };
import mailboxesEn from "../../messages/mailboxes.en.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;

beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

const state: JoinState = { at: "resolving" };
const door = (state: JoinState): JoinDoor => ({
  state,
  stations: ["account", "verify", "factor", "codes", "plan", "mailbox"],
  note: "managed-open",
  invited: false,
  busy: false,
  refusal: null,
  fields: { code: "", email: "", name: "", password: "", otp: "" },
  suggestion: null,
  pending: { said: null, act: "Sign out", signingOut: false, again: () => {} },
  type: () => {},
  redeem: () => {},
  register: () => {},
  toInvite: () => {},
  takeSuggestion: () => {},
  changeAddress: () => {},
  signIn: { href: "/login" },
  resend: () => {},
  recheck: () => {},
  addPasskey: () => {},
  useAuthenticator: () => {},
  copyKey: () => {},
  openAuthenticator: () => {},
  activate: () => {},
  leaveAuthenticator: () => {},
  copyCodes: () => {},
  downloadCodes: () => {},
  save: () => {},
  codesDone: () => {},
  retryCodes: () => {},
  accountPage: null,
  later: { href: "/" },
  open: { href: "/#/first-run" },
  addMailbox: { href: "/#/first-run/add" },
  retry: () => {},
  leave: { href: "/" },
  signInAgain: { href: "/login?next=join" },
  waitlist: { href: "/#pricing" },
  demo: { href: "/?demo=1" },
  slots: { mailbox: () => null, authenticatorQr: () => null },
});

const messages = (locale: "en" | "de") =>
  locale === "en" ? { ...doorsEn, ...mailboxesEn } : { ...doorsDe, ...mailboxesDe };

const screenshotDir = process.env.SETUP_ONBOARDING_SCREENSHOT_DIR ?? "build/setup-onboarding-captures";

async function draw(locale: "en" | "de", width: 390 | 1440): Promise<void> {
  const html = renderToStaticMarkup(
    <TextProvider locale={locale} messages={messages(locale) as never} timeZone="UTC">
      <JoinPage door={door(state)} />
    </TextProvider>,
  );
  const page = await browser!.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    hasTouch: width === 390,
  });
  try {
    await page.setContent(
      pageOf(
        {
          html,
          root: `data-face="paper" data-scheme="light" data-device="${width === 390 ? "phone" : "desktop"}" data-touch="${width === 390 ? 1 : 0}"`,
        },
        "",
        ["packages/app/src/doors/join/placement.css"],
      ),
    );
    const expected =
      locale === "en" ? "Finding where your setup stands…" : "Wir sehen nach, wo deine Einrichtung steht…";
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(
      locale === "en" ? "One moment" : "Einen Moment",
    );
    expect(await page.getByRole("status").textContent()).toBe(expected);
    expect(await page.getByRole("status").isVisible()).toBe(true);
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: join(screenshotDir, `resumed-setup-${locale}-${width}.png`),
      animations: "disabled",
      fullPage: true,
    });
  } finally {
    await page.close();
  }
}

describe("resumed setup card", () => {
  it.each([
    ["en", 1440],
    ["en", 390],
    ["de", 1440],
    ["de", 390],
  ] as const)(
    "draws the live-answer wait in %s at %i px and captures it",
    async (locale, width) => {
      await draw(locale, width);
    },
    60_000,
  );
});
