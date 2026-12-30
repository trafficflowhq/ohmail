/** @vitest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { within } from "@testing-library/react";
import {
  act, answerConsentWith, answerSyncWith, goTo, installShellEnv, mailbox, mountShell, teardownShellEnv, tick,
} from "./fixtures/live-walk-shell";
import { LocaleShell } from "../app/(product)/LocaleShell";
import { AccountLocale } from "../app/(product)/mailbox/AccountLocale";
import { WebGeneralPane } from "../app/(product)/mailbox/WebGeneralPane";
import { apiOwnerHolds, bindApiOwner, boundApiOwner } from "../app/api-client";
import { LOCALE_COOKIE, LOCALE_STORAGE_KEY, fillFrom, localeFromCookieHeader, type AppLocale } from "../app/shell/locale";
import * as catalog from "../i18n/catalog";
import type { Messages } from "../i18n/catalog";
import en from "../messages/en.json";
import de from "../messages/de.json";

/**
 * The language chosen on a second device after this tab chose one: the settings doorbell brings the account's newer
 * answer, and this tab follows it. An answer older than the tab's own choice is `language-first-press.test.tsx`.
 */

const h = React.createElement;
const OWNER = "acct_live_1";
const GERMAN = fillFrom(en as never, de as never) as unknown as Messages;

let accountLocale: AppLocale | null;
let patches: Array<Record<string, unknown>>;
let reads: number[];

const json = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

/** The account write path, and the phone's later write changing what `GET /consent` answers. */
function scriptAccount(): void {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/consent/settings") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      patches.push(body);
      accountLocale = body.locale === "en" ? null : (body.locale as AppLocale | null);
      answerConsentWith({ locale: accountLocale });
      return json({ locale: accountLocale });
    }
    if (url.includes("/consent") && (init?.method ?? "GET") === "GET") reads.push(1);
    return inner(input as RequestInfo, init);
  }) as typeof globalThis.fetch;
}

function device(locale: AppLocale): void {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/`;
}

async function mountCloud(): Promise<HTMLElement> {
  const initialLocale = localeFromCookieHeader(document.cookie) ?? "en";
  const ownerHolds = (owner: string) => boundApiOwner() === owner && apiOwnerHolds("/consent/settings");
  return mountShell([mailbox()], {
    locale: initialLocale,
    general: WebGeneralPane,
    wrap: (shell) => h(LocaleShell, {
      initialLocale,
      initialMessages: initialLocale === "de" ? GERMAN : (en as unknown as Messages),
      children: h(AccountLocale, { owner: OWNER, ownerHolds, children: shell }),
    }),
  });
}

const languageButton = (host: HTMLElement, name: string): HTMLButtonElement =>
  within(host).getByRole<HTMLButtonElement>("radio", { name });
const pressedLanguage = (host: HTMLElement): string[] =>
  within(host).queryAllByRole("radio", { name: /^(Deutsch|English)$/ })
    .filter((button) => button.getAttribute("aria-checked") === "true")
    .map((button) => button.textContent ?? "");

function rendering(host: HTMLElement): Record<string, unknown> {
  return {
    lang: document.documentElement.lang,
    stored: window.localStorage.getItem(LOCALE_STORAGE_KEY),
    cookie: localeFromCookieHeader(document.cookie),
    pressed: pressedLanguage(host),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await tick(20);
}

/** The sync channel's settings doorbell — the row `recordSettingsChange` leaves behind. */
const doorbellPage = (): Response =>
  new Response(JSON.stringify({
    changes: {
      creates: [{
        type: "settings", op: "update", id: "acct_live_1", seq: 500,
        updatedAt: "2026-08-04T10:00:00.000Z",
        entity: { accountId: "acct_live_1", updatedAt: "2026-08-04T10:00:00.000Z" },
      }],
      updates: [], moves: [], deletes: [],
    },
    cursor: "c-doorbell", hasMore: false, serverTime: "2026-08-04T10:00:00.000Z",
  }), { status: 200, headers: { "content-type": "application/json" } });

beforeAll(async () => {
  await catalog.loadCatalog("en");
  await catalog.loadCatalog("de");
});

describe("Settings → General → Language on two devices", () => {
  beforeEach(() => {
    installShellEnv();
    document.cookie = `tf_owner=${OWNER}; Path=/`;
    bindApiOwner(OWNER);
    window.localStorage.clear();
    document.cookie = `${LOCALE_COOKIE}=; Path=/; Max-Age=0`;
    document.documentElement.lang = "";
    patches = [];
    reads = [];
  });
  afterEach(async () => {
    await teardownShellEnv();
    bindApiOwner(null);
    document.cookie = "tf_owner=; Path=/; Max-Age=0";
  });

  it("a later choice on another device reaches a tab that made one itself", async () => {
    // An English account (null) on a German device — the device holds, as the null rule says.
    accountLocale = null;
    answerConsentWith({ locale: null });
    scriptAccount();
    device("de");
    const host = await mountCloud();
    await goTo("settings/general");
    await settle();
    expect(rendering(host), "the German device holds while the account asks for nothing").toEqual({
      lang: "de", stored: "de", cookie: "de", pressed: ["Deutsch"],
    });

    // This computer presses English: the account write takes, and the page moves with it.
    await act(async () => { languageButton(host, "English").click(); });
    await settle();
    expect(patches).toEqual([{ locale: "en" }]);
    expect(rendering(host)).toEqual({ lang: "en", stored: "en", cookie: "en", pressed: ["English"] });
    const readsAfterPress = reads.length;

    // The PHONE presses German — a LATER write than this tab's. The doorbell row arrives on /sync
    // and the settings-stamp re-ask answers "de"; the tab follows the account as every device does.
    accountLocale = "de";
    answerConsentWith({ locale: "de" });
    let served = false;
    answerSyncWith((): Response => {
      if (served) return new Response(JSON.stringify({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "c1", hasMore: false, serverTime: "2026-08-04T10:00:00.000Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
      served = true;
      return doorbellPage();
    });
    await tick(30_000);
    await settle();

    expect(reads.length, "the doorbell never made the tab re-ask the account").toBeGreaterThan(readsAfterPress);
    expect(rendering(host), "the account's later answer from another device never arrived").toEqual({
      lang: "de", stored: "de", cookie: "de", pressed: ["Deutsch"],
    });
    expect(patches, "the adoption wrote nothing back to the account").toEqual([{ locale: "en" }]);
  });

  it("it reaches a tab that made none", async () => {
    // Same account, same doorbell, same phone press; only the tab's own write is missing.
    accountLocale = null;
    answerConsentWith({ locale: null });
    scriptAccount();
    device("en");
    const host = await mountCloud();
    await goTo("settings/general");
    await settle();
    expect(rendering(host)).toEqual({ lang: "en", stored: "en", cookie: "en", pressed: ["English"] });
    expect(patches, "nothing was written").toEqual([]);

    accountLocale = "de";
    answerConsentWith({ locale: "de" });
    let served = false;
    answerSyncWith((): Response => {
      if (served) return new Response(JSON.stringify({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "c1", hasMore: false, serverTime: "2026-08-04T10:00:00.000Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
      served = true;
      return doorbellPage();
    });
    await tick(30_000);
    await settle();

    expect(rendering(host), "the doorbell answer did not reach an untouched tab either — harness, not guard").toEqual({
      lang: "de", stored: "de", cookie: "de", pressed: ["Deutsch"],
    });
  });
});
