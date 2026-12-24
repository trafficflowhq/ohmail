/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { launchRefused } from "@trafficflow/services/mail";
import { mailboxProbes } from "./join-mailbox-probes.js";

const AUTHORIZE = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=2";
const FULL = {
  user: {
    userId: "u1", accountId: "a1", email: "pat@family.example", displayName: "Pat", emailVerified: true,
    twofaEnrolled: { webauthn: false, totp: true, recoveryCodes: true },
  },
  scope: "full",
};
const refusedAuth = () => {
  const r = launchRefused("auth", false) as unknown as { httpStatus: number; code: string; message: string; details: unknown };
  return { status: r.httpStatus, body: { error: { code: r.code, message: r.message, details: r.details } } };
};

let available = true;
let starts: unknown[] = [];
let navigated: string | null = null;
let passwordRequests = 0;
let unmount: (() => Promise<void>) | null = null;
let originalFetch: typeof globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(window, "location")!;

beforeEach(() => {
  available = true;
  starts = [];
  navigated = null;
  passwordRequests = 0;
  sessionStorage.clear();
  originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.includes("/auth/session")) return json(200, FULL);
    if (url.includes("/oauth/microsoft/availability")) return json(200, { available, device: false });
    if (url.includes("/oauth/microsoft/start")) {
      starts.push(JSON.parse(String(init?.body ?? "{}")));
      return json(201, { authorizeUrl: AUTHORIZE, state: "STATE-H" });
    }
    if (url.endsWith("/mailboxes") && method === "POST") {
      passwordRequests += 1;
      const r = refusedAuth();
      return json(r.status, r.body);
    }
    if (url.includes("/mailboxes")) return json(200, { items: [] });
    return json(200, {});
  }) as unknown as typeof globalThis.fetch;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      get href() { return document.URL; },
      get origin() { return new URL(document.URL).origin; },
      get search() { return new URL(document.URL).search; },
      get pathname() { return new URL(document.URL).pathname; },
      get hash() { return new URL(document.URL).hash; },
      assign: (url: string) => { navigated = url; },
      replace: () => {},
    },
  });
});

afterEach(async () => {
  if (unmount) await unmount();
  unmount = null;
  globalThis.fetch = originalFetch;
  Object.defineProperty(window, "location", realLocation);
  vi.restoreAllMocks();
});

async function openedOn(tile: string | null) {
  vi.resetModules();
  process.env.NEXT_PUBLIC_API_BASE = "/api";
  delete process.env.NEXT_PUBLIC_OHMAIL_FLAVOR;
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { NextIntlClientProvider } = await import("next-intl");
  const { JoinRoute: JoinScreen } = await import("../app/(product)/join/JoinRoute.js");
  (globalThis as unknown as { React: unknown }).React = React;
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(NextIntlClientProvider, {
      locale: "en", messages: en, timeZone: "UTC",
      children: React.createElement(JoinScreen, { initialCode: "", publicSignup: true }),
    }));
  });
  await settle();
  unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) ?? null;
  const press = async (label: string) => {
    const b = button(label);
    expect(b, `no "${label}" button`).toBeTruthy();
    await act(async () => { b!.click(); });
    await settle();
  };
  /* The step is the one connect form: its fields by their labels, its tiles by their names, its refusal by its role. */
  const probes = mailboxProbes(host, en, act);
  if (tile !== null) await probes.choose(tile);
  await settle();
  const enter = async (name: string) => {
    const field = probes.input(name)!;
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settle();
  };
  return { ...probes, host, button, press, enter };
}

describe("mailbox authentication on the join wizard", () => {
  it("sends only the Microsoft sign-in start when the Microsoft preset is selected", async () => {
    const ui = await openedOn(en.providerPicker.microsoftShort);
    expect(ui.field("join-mb-pass")).toBeNull();
    expect(ui.button(en.mailboxes.microsoftUseAppPassword)).toBeNull();
    await ui.press(en.mailboxes.oauthContinue);
    expect(starts).toEqual([{ returnTo: "/join" }]);
    expect(navigated).toBe(AUTHORIZE);
    expect(passwordRequests).toBe(0);
  });

  it("explains the unavailable sign-in when the Microsoft preset cannot sign in", async () => {
    available = false;
    const ui = await openedOn(null);
    await ui.type("join-mb-address", ["fixture", "outlook.com"].join("@"));
    await ui.enter("join-mb-address");
    expect(ui.host.textContent).toContain(en.mailboxes.microsoftUnavailable);
    expect(ui.field("join-mb-pass")).toBeNull();
    expect(ui.button(en.mailboxes.oauthContinue)).toBeNull();
    expect(passwordRequests).toBe(0);
    expect(starts).toEqual([]);
  });

  it("another provider's refusal is untouched by the Microsoft door", async () => {
    const ui = await openedOn("Gmail");
    await ui.type("join-mb-address", ["fixture", "mail.example"].join("@"));
    await ui.type("join-mb-pass", ["fixture", "pass"].join("-"));
    await ui.press(en.join.connectMailbox);
    expect(passwordRequests).toBe(1);
    expect(ui.refusal()).toBe(en.mailboxes.probe_auth);
    expect(ui.button(en.mailboxes.oauthContinue)).toBeNull();
  });
});
