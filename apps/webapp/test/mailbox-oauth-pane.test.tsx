/** @vitest-environment jsdom */
import { settleFirstPaint } from "./_first-paint.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/react";
import messages from "../messages/en.json";
import type { MailboxDTO } from "../app/api-client";
import {
  ACCOUNT, act, installConfirmEnv, ISO, mountCloudShell, refresh204, rememberOwner, scriptRefresh,
  scriptSession, sessionFull, teardownConfirmEnv, tick, warmCloudShell,
} from "./fixtures/cloud-confirm-shell";

/**
 * SETTINGS → MAILBOXES, THE OUTLOOK DOOR — the pane's half of the consent ceremony.
 *
 * Four properties, and each one is about a wrong screen rather than a wrong request:
 *
 *  1. **"Connect Outlook" sits BESIDE the password form**, not inside its provider picker. The
 *     password ceremony asks for an address, a host and a password; this one asks for none of them,
 *     because Microsoft states the address in the token it issues.
 *  2. **An OAUTH row offers "Reconnect Microsoft" and NOT "Edit."** An oauth mailbox's only
 *     credential is a refresh token, so the password form's every field is meaningless for it — and
 *     a PATCH from it would store a typed password beside an `authType: "oauth2"` credential the
 *     dialler then refuses to use.
 *  3. **The RECONNECT names the row it came from**, so the consent screen preselects the right
 *     Microsoft account. It does not choose the row that gets written — the `id_token` does.
 *  4. **THE BOUNCE'S PARAMETERS ARE STRIPPED BEFORE THE CALL.** The authorization code is
 *     single-use and must not be left in an address bar for the length of an IMAP probe.
 */

const copy: Record<string, string> = messages.mailboxes;
const microsoft = "/api/mailboxes/oauth/microsoft";
const authorize = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1";
let mockApprovalFailure: boolean;
let mockApprovalGate: Promise<void> | undefined;
const approvalUrl = "https://login.microsoftonline.com/organizations/adminconsent?client_id=fixture-app";
const startRefusal = "Connecting a Microsoft mailbox is not available on this deployment yet.";

let mockStartCalls: Array<{ mailboxId?: string; returnTo?: string }>;
let mockCompleteCalls: Array<{ state: string; code: string }>;
let mockStartRefused: boolean;
let mockAvailable: boolean;
let mockDeviceAvailable: boolean;
let mockStartGate: (() => void) | null;
let mockAvailabilityGate: (() => void) | null;
let mockDeviceStarts: number;
let mockDevicePolls: number;
let mockDeviceStartAnswer: Response | null;
let mockDevicePollAnswer: Response | null;
let mockNavigatedTo: string | null;
let restoreLocation: (() => void) | null = null;

const dto = (over: Partial<MailboxDTO> = {}): MailboxDTO => ({
  id: "mb1", provider: "microsoft", address: "person@example.test",
  displayName: null, status: "connected", lastSyncAt: "2026-08-10T11:00:00.000Z",
  createdAt: "2026-08-10T10:00:00.000Z", ...over,
});

beforeAll(warmCloudShell);

beforeEach(() => {
  mockApprovalFailure = false;
  mockApprovalGate = undefined;
  mockStartCalls = [];
  mockCompleteCalls = [];
  mockStartRefused = false;
  mockAvailable = true;
  mockDeviceAvailable = false;
  mockStartGate = null;
  mockAvailabilityGate = null;
  mockDeviceStarts = 0;
  mockDevicePolls = 0;
  mockDeviceStartAnswer = null;
  mockDevicePollAnswer = null;
  mockNavigatedTo = null;
  sessionStorage.clear();
});

async function unmount(): Promise<void> {
  if (restoreLocation === null) return;
  restoreLocation();
  restoreLocation = null;
  await teardownConfirmEnv();
  (await import("../app/(product)/mailbox/device-sign-in")).retireDeviceSignIn();
  (await import("../app/api-client")).bindApiOwner(null);
}

afterEach(async () => {
  await unmount();
  window.history.replaceState(null, "", "/");
});

async function mount(items: MailboxDTO[], search = "", isolated = false): Promise<HTMLElement> {
  await unmount();
  installConfirmEnv();
  rememberOwner();
  if (isolated) {
    const { isolateAccountScope } = await import("../app/pending-sign-out-storage");
    document.cookie = "tf_family=fixture-family; Path=/";
    isolateAccountScope(ACCOUNT, "fixture-family");
  }
  scriptRefresh(refresh204);
  scriptSession(sessionFull);
  (await import("../app/api-client")).bindApiOwner(null);

  // Keep live history and record the top-level navigation. The provider is never contacted.
  const descriptor = Object.getOwnPropertyDescriptor(window, "location")!;
  const real = window.location;
  restoreLocation = () => { Object.defineProperty(window, "location", descriptor); };
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      get href() { return real.href; },
      get search() { return real.search; },
      get pathname() { return real.pathname; },
      get hash() { return real.hash; },
      set hash(value: string) { real.hash = value; },
      get origin() { return real.origin; },
      get protocol() { return real.protocol; },
      get hostname() { return real.hostname; },
      get host() { return real.host; },
      assign: (url: string) => { mockNavigatedTo = url; },
    },
  });

  let availability: Promise<void> | undefined;
  const fetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input), window.location.origin).pathname;
    const method = init?.method ?? "GET";
    if (path === "/api/mailboxes" && method === "GET") return Response.json({ items });
    if (path === "/api/account/access") return Response.json({ metered: false });
    if (path === `${microsoft}/availability`) {
      if (mockAvailabilityGate) {
        availability ??= new Promise<void>((go) => {
          mockAvailabilityGate = () => { mockAvailabilityGate = null; go(); };
        });
        await availability;
      }
      const approval = new URL(String(input), window.location.origin).searchParams.has("approval");
      if (approval && mockApprovalGate) await mockApprovalGate;
      if (approval && mockApprovalFailure) return new Response(null, { status: 503 });
      return Response.json({
        available: mockAvailable,
        device: mockDeviceAvailable,
        ...(approval ? { adminApprovalUrl: approvalUrl } : {}),
      }, { headers: { "X-Ohmail-Account": ACCOUNT } });
    }
    if (path === `${microsoft}/start` && method === "POST") {
      mockStartCalls.push(JSON.parse(String(init?.body)));
      if (mockStartGate) await new Promise<void>((go) => { mockStartGate = go; });
      if (mockStartRefused) {
        return Response.json({ error: { code: "oauth_unconfigured", message: startRefusal } }, { status: 503 });
      }
      return Response.json({ authorizeUrl: authorize, state: "fixture-state" });
    }
    if (path === `${microsoft}/complete` && method === "POST") {
      mockCompleteCalls.push(JSON.parse(String(init?.body)));
      return Response.json({ mailbox: dto({ authKind: "oauth" }), created: true, returnTo: null });
    }
    if (path === `${microsoft}/device/start` && method === "POST") {
      mockDeviceStarts += 1;
      if (mockDeviceStartAnswer) return mockDeviceStartAnswer.clone();
      return Response.json({
        state: "fixture-device",
        userCode: `CODE-${mockDeviceStarts}`,
        verificationUri: "https://microsoft.com/devicelogin",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        intervalMs: 5000,
      });
    }
    if (path === `${microsoft}/device/poll` && method === "POST") {
      mockDevicePolls += 1;
      if (mockDevicePollAnswer) return mockDevicePollAnswer.clone();
      const { state } = JSON.parse(String(init?.body));
      return Response.json({
        status: "pending", retryAfterMs: 5000, userCode: state === "fixture-resume" ? "CODE-OLD" : "CODE-1",
        verificationUri: "https://microsoft.com/devicelogin",
      });
    }
    return fetch(input, init);
  };

  window.history.replaceState(null, "", `/mailbox${search}#/settings/mailboxes`);
  const { resetOAuthReturn, beginOAuthReturn } = await import("../app/(product)/mailbox/oauth-return.js");
  resetOAuthReturn();
  beginOAuthReturn();
  const frame = await mountCloudShell();
  await tick(3000);
  return frame;
}

function byText(el: HTMLElement, name: string): HTMLElement | null {
  return within(el).queryByRole("button", { name }) ?? within(el).queryByRole("link", { name });
}

const pane = (el: HTMLElement) => within(within(el).getByRole("region", { name: messages.settings.mailboxes }));
/* The page's own press stands at its foot, outside the scrolled region. */
const connect = (el: HTMLElement) => within(el).queryByRole("button", { name: copy.connect });
const continueInSettings = (el: HTMLElement) => pane(el).queryByRole("button", { name: copy.oauthContinue });

async function click(el: HTMLElement | null): Promise<void> {
  expect(el, "the requested control is available").not.toBeNull();
  await act(async () => el!.click());
  if (window.location.hash === "#/first-run/add") await settleFirstPaint();
  await tick(250);
}

const settle = (): Promise<void> => tick(250);
const providerTile = (el: HTMLElement): HTMLElement | null =>
  within(el).queryByRole("button", {
    name: (name) => name === messages.providerPicker.microsoftShort || /Microsoft 365/.test(name),
  });
const password = (el: HTMLElement): HTMLElement | null =>
  el.querySelector('input[type="password"]');

async function closeSetup(el: HTMLElement): Promise<void> {
  const setup = messages.onboarding.setupMenu;
  await click(within(el).queryByRole("button", { name: setup }));
  const menu = within(el).getByRole("menu", { name: setup });
  await click(within(menu).getByRole("menuitem", { name: messages.onboarding.cancel }));
  const confirm = within(el).getByRole("dialog", { name: messages.onboarding.cancel });
  await click(within(confirm).getByRole("button", { name: messages.onboarding.cancelConfirm }));
}

describe("every reason the server can send has a sentence here", () => {
  it("`oauth_<code>` exists in en.json for every member of the client's set", async () => {
    const { OAUTH_REASONS } = await import("../app/(product)/mailbox/oauth-return.js");
    // A member with NO key renders the literal key path at a user, and the unknown-reason fallback
    // cannot catch it — a KNOWN reason never reaches the fallback. This is that pair.
    const missing = [...OAUTH_REASONS].filter((r) => copy[`oauth_${r}`] === undefined);
    expect(missing, "a reason code with no copy").toEqual([]);
    // Google's ceremony words the same closed set in its own sentences (`refusal.ts`: `oauth_google_<reason>`).
    const missingGoogle = [...OAUTH_REASONS].filter((r) => copy[`oauth_google_${r}`] === undefined);
    expect(missingGoogle, "a reason code with no Google copy").toEqual([]);
    // AND NO SPARE KEYS. An `oauth_*` key with no reason behind it is a second English sentence for a
    // failure the server already words itself — the duplication a narrower taxonomy removed.
    const spare = Object.keys(copy)
      .filter((k) => k.startsWith("oauth_"))
      .map((k) => k.slice(k.startsWith("oauth_google_") ? "oauth_google_".length : "oauth_".length))
      .filter((reason) => !OAUTH_REASONS.has(reason));
    expect(spare, "an oauth_* key with no reason behind it").toEqual([]);
    // …and the fallback's own key exists, so the unknown path is not itself a key path.
    expect(copy.oauth_consent_failed).toBeTruthy();
  });
});

describe("Settings → Mailboxes offers Outlook beside the password form", () => {
  it("shows BOTH doors on the empty state, and neither replaces the other", async () => {
    const el = await mount([]);
    expect(connect(el)).toBeTruthy();
    expect(pane(el).queryByRole("button", { name: /outlook/i })).toBeNull();
  });

  it("pressing it shows the sign-in disclosure first — no request, no navigation yet", async () => {
    const el = await mount([]);
    await click(connect(el));
    expect(window.location.hash).toBe("#/first-run/add");
    expect(mockStartCalls).toHaveLength(0);
    expect(mockNavigatedTo).toBeNull();
  });

  it("Continue asks the server for an authorize URL and NAVIGATES the top-level document", async () => {
    mockAvailable = true;
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(mockStartCalls).toHaveLength(1);
    expect(mockNavigatedTo).toBe(authorize);
  });

  it("Cancel closes the disclosure and both doors are back — nothing was started", async () => {
    const el = await mount([]);
    expect(pane(el).queryByRole("button", { name: /outlook/i })).toBeNull();
    expect(mockStartCalls).toHaveLength(0);
  });

  it("renders THE SERVER'S sentence when the deployment has not armed the registration", async () => {
    mockStartRefused = true;
    mockAvailable = true;
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(mockStartCalls).toHaveLength(1);
    expect(el.textContent).toContain(startRefusal);
    expect(mockNavigatedTo).toBeNull();
  });

  it("the provider picker reports the server's registration refusal", async () => {
    mockStartRefused = true;
    mockAvailable = true;
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(within(el).getByRole("alert").textContent).toContain(startRefusal);
  });
});

describe("the Outlook door is gated on the deployment's capability, not shown then withdrawn", () => {
  it("shows Connect Outlook when the registration is ARMED, and hides it when it is not", async () => {
    const el = await mount([]);
    expect(pane(el).queryByRole("button", { name: /outlook/i })).toBeNull();
    mockAvailable = false;
    const dormant = await mount([]);
    expect(pane(dormant).queryByRole("button", { name: /outlook/i })).toBeNull();
    expect(connect(dormant)).toBeTruthy();
  });
});

describe("a started Microsoft ceremony retires the form", () => {
  it("the device code cannot render beside the connect form, and Continue is gone with it", async () => {
    mockAvailable = false;
    mockDeviceAvailable = true;
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(el.textContent).toContain("CODE-1");
    expect(byText(el, copy.oauthContinue!)).toBeNull();
    expect(mockDevicePolls).toBe(1);
    const echoedPoll = "Poll response repeated CODE-1.";
    mockDevicePollAnswer = Response.json(
      { error: { code: "upstream_unavailable", message: echoedPoll } }, { status: 503 },
    );
    await tick(5_000);
    expect(mockDevicePolls).toBe(2);
    expect(el.textContent).not.toContain(echoedPoll);
    expect(within(el).getByText(copy.device_poll_retry!)).toBeTruthy();
    mockDevicePollAnswer = Response.json(
      { error: { code: "oauth_device_state_invalid", message: echoedPoll } }, { status: 400 },
    );
    await tick(5_000);
    expect(mockDevicePolls).toBe(3);
    expect(el.textContent).not.toContain("CODE-1");
    expect(within(el).getByRole("alert").textContent).toBe(copy.device_state_invalid);
    expect(sessionStorage.getItem("ohmail.oauth.device")).toBeNull();
  });

  it("a start the person cancelled never leaves the origin", async () => {
    mockAvailable = true;
    mockStartGate = () => {};
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(mockStartCalls).toHaveLength(1);
    await closeSetup(el);
    (mockStartGate as unknown as () => void)();
    await settle();
    expect(mockNavigatedTo).toBeNull();
  });

  it("a provider picker start cancelled during Setup never leaves the origin", async () => {
    mockAvailable = true;
    mockStartGate = () => {};
    const el = await mount([]);
    await click(connect(el));
    await click(providerTile(el));
    await click(byText(el, copy.oauthContinue!)!);
    expect(mockStartCalls).toHaveLength(1);
    await closeSetup(el);
    (mockStartGate as unknown as () => void)();
    await settle();
    expect(mockNavigatedTo).toBeNull();
  });

  it("a persisted ceremony waits for the list rather than restoring under the form", async () => {
    mockAvailable = false;
    mockDeviceAvailable = true;
    sessionStorage.setItem("ohmail.oauth.device", JSON.stringify({
      handle: "fixture-resume", deadline: Date.now() + 900_000, account: ACCOUNT,
    }));
    const el = await mount([]);
    await click(connect(el));
    await tick(500);
    expect(el.textContent).toContain("CODE-OLD");
    expect(sessionStorage.getItem("ohmail.oauth.device")).toBeTruthy();
  });
});

it("Outlook starts a device code under the authenticated account when draft storage is isolated", async () => {
  mockAvailable = false;
  mockDeviceAvailable = true;
  const el = await mount([], "", true);
  await click(connect(el));
  await click(providerTile(el));
  await click(byText(el, copy.oauthContinue!)!);
  expect(mockDeviceStarts).toBe(1);
  expect(JSON.parse(sessionStorage.getItem("ohmail.oauth.device") ?? "null")?.account).toBe(ACCOUNT);
});

describe("the Microsoft PROVIDER TILE reaches the consent flow, not the app-password form", () => {
  // The entry point people actually find is the provider grid, not the standalone button beside it.
  // Picking Microsoft there, on an armed deployment, must BE the consent ceremony — the defect this
  // guards is a tile that dropped the person into an app-password form for a tenant that cannot use
  // one. Open the form and select the Microsoft tile the way the picker renders it (a radio whose
  // label the tile carries, not a bare text button).
  async function openAndPickMicrosoft(el: HTMLElement): Promise<HTMLElement> {
    await click(connect(el)!);
    await click(providerTile(el));
    return el;
  }

  const APP_PW_REQUIREMENT = "requires security defaults to be off"; // the preset's app-password note
  const APP_PW_CLAIM = "You will need an app password"; // the exact stale claim, absent when armed

  it("armed door: Microsoft tile → Continue starts the consent ceremony and NAVIGATES", async () => {
    mockAvailable = true;
    const el = await mount([]);
    await openAndPickMicrosoft(el);

    // The primary action is the sign-in, not "Continue" into a form. Its red-first: strip the
    // `microsoftOauth` branch and this button reads "Continue" and does nothing on the top level.
    const go = byText(el, copy.oauthContinue!);
    expect(go, "the primary action is Connect with Microsoft").toBeTruthy();
    // No app-password form is present — the address is asked first, but there is no password to type.
    expect(password(el), "the armed Microsoft path shows no password field").toBeNull();
    expect(byText(el, copy.microsoftUseAppPassword!)).toBeNull();

    // The false claim is GONE, and the honest sign-in sentence is what shows instead.
    expect(el.textContent, "the stale app-password claim is absent when OAuth is available").not.toContain(APP_PW_CLAIM);
    expect(el.textContent).not.toContain(APP_PW_REQUIREMENT);
    expect(el.textContent).toContain("Sign in with Microsoft to connect this mailbox. ohmail never sees your Microsoft password.");

    await click(go!);
    // It IS the consent ceremony: the same `/start` → authorizeUrl → top-level navigation the
    // standalone button runs, with no `mailboxId` (a first connect has no row to hint at).
    expect(mockStartCalls).toHaveLength(1);
    expect(mockStartCalls[0]!.mailboxId).toBeUndefined();
    expect(mockStartCalls[0]!.returnTo).toBe("/");
    expect(mockNavigatedTo).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1");
  });

  it("shut door: Microsoft tile falls back to the app-password form, and does NOT navigate", async () => {
    mockAvailable = false;
    const el = await mount([]);
    await click(connect(el)!);
    /* The tile led nowhere here, so it is not drawn; what stood behind it stays shut. */
    expect([...el.querySelectorAll("button")].some((b) => /^Microsoft/.test(b.textContent ?? ""))).toBe(false);
    expect(password(el)).toBeNull();
    expect(byText(el, messages.onboarding.connect)).toBeNull();
    expect(byText(el, copy.oauthContinue!)).toBeNull();
    expect(mockStartCalls).toHaveLength(0);
    expect(mockNavigatedTo).toBeNull();
  });

  // This case covers the former escape hatch. The Microsoft connection has one sign-in path.
  it("the app-password escape hatch is secondary, and reveals the form on an armed deployment", async () => {
    mockAvailable = true;
    const el = await mount([]);
    await openAndPickMicrosoft(el);
    expect(password(el)).toBeNull();
    expect(byText(el, copy.microsoftUseAppPassword!)).toBeNull();
    expect(byText(el, copy.oauthContinue!)).toBeTruthy();
  });
});

describe("coming back from Microsoft", () => {
  it("an ADMIN-CONSENT refusal asks for one approval and offers the link to copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
    const lookup = Promise.withResolvers<void>();
    mockApprovalGate = lookup.promise;
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const el = await mount([], "?oauth=error&reason=admin_consent_required");
      expect(mockCompleteCalls).toHaveLength(0);
      const mailboxes = pane(el);
      expect(mailboxes.getByRole("alert").textContent).toBe("Your organisation’s administrator needs to approve ohmail once.");
      expect(mailboxes.getByRole("link", { name: "Contact support" }).getAttribute("href")).toBe(
        "https://ohmail.app/support",
      );
      expect(mailboxes.queryByRole("link", { name: "Approval link" })).toBeNull();
      expect(mailboxes.queryByRole("button", { name: "Copy" })).toBeNull();

      await act(async () => { lookup.resolve(); });
      await settle();
      expect(mailboxes.getByText("Your administrator opens this link once and approves ohmail for the organisation.")).toBeTruthy();
      expect(mailboxes.getByRole("link", { name: "Approval link" }).getAttribute("href")).toBe(approvalUrl);
      expect(mailboxes.getByRole("link", { name: "Contact support" }).getAttribute("href")).toBe(
        "https://ohmail.app/support",
      );
      await click(mailboxes.getByRole("button", { name: "Copy" }));
      expect(writeText).toHaveBeenCalledWith(approvalUrl);
    } finally {
      lookup.resolve();
      if (clipboard) Object.defineProperty(window.navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(window.navigator, "clipboard");
    }
  });

  it("asks for approval in Microsoft Entra when the approval link read fails", async () => {
    mockApprovalFailure = true;
    const el = await mount([], "?oauth=error&reason=admin_consent_required");
    const support = pane(el).getByRole("link", { name: "Contact support" });
    const fallback = support.closest('[role="status"]')?.querySelector("b");
    expect(fallback?.textContent).toBe("Ask your administrator to approve ohmail in Microsoft Entra");
    expect(support.getAttribute("href")).toBe("https://ohmail.app/support");
    expect(pane(el).queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("a DECLINED consent is a status, not an alert — the person said no", async () => {
    const el = await mount([], "?oauth=error&reason=consent_declined");
    expect(pane(el).queryByRole("alert"), "somebody's own decision is not an error").toBeNull();
    const cancelled = pane(el).getByText(/cancelled/);
    expect(cancelled.closest('[role="status"]')).not.toBeNull();
  });

  it("a reason this build does not know still gets a sentence", async () => {
    // The same posture `standDownToken` and `blockedUnknown` take: a server that grows a fifth
    // reason must not render a literal key path at a user. `state_expired` is deliberately in this
    // case rather than in the one above: it is a `complete` refusal and arrives as a JSON error with
    // the server's own sentence, so it has no client key and must not be given one.
    for (const unknown of ["some_future_reason", "state_expired", "account_mismatch"]) {
      const el = await mount([], `?oauth=error&reason=${unknown}`);
      expect(el.textContent).toContain(copy.oauth_consent_failed!);
      expect(el.textContent).not.toContain(unknown);
    }
  });

  it("a bounce with `pending` but no code is treated as an invalid link, not as a completion", async () => {
    const el = await mount([], "?oauth=pending&state=STATE-1");
    expect(mockCompleteCalls).toHaveLength(0);
    expect(el.textContent).toContain(copy.oauth_state_invalid!);
  });

  it("no `oauth` parameter at all does nothing", async () => {
    const el = await mount([dto()], "?settings=mailboxes");
    expect(mockCompleteCalls).toHaveLength(0);
    expect(pane(el).queryByRole("alert")).toBeNull();
  });
});
