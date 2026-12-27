/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import messages from "../messages/en.json";
import de from "../messages/de.json";
import { firstScreenCatalog } from "../i18n/first-screen";

/**
 * `/approve` — the browser's one confirm for a desktop's sign-in, asserted on RENDERED output: the
 * computer named in its own words with a network class, never an address; one Confirm; a stale
 * factor answered INLINE (a code or a passkey) and the confirm retried the moment it verifies — no
 * password, no `/login`, nothing to copy; a signed-out browser sent through the ordinary sign-in
 * with the request id kept in the tab, never the URL; a busy server a wait with Confirm live; each
 * of the request's endings its own sentence. The page settles whose browser this is BEFORE it asks
 * for the request: the real-client cases drive that through the storage-owner gate, with no mock in front.
 */

process.env.NEXT_PUBLIC_API_BASE = "/api";
(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const ID = "4f9a3c1e-2b7d-4e8f-9a01-23456789abcd";
const ACCT = "acct-1";
const OTHER = "acct-2";
const replaced: string[] = [];
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (to: string) => replaced.push(to), replace: (to: string) => replaced.push(to) }),
}));

type Answer<T> = () => Promise<T>;
let readAnswers: Answer<unknown>[] = [];
let confirmAnswers: Answer<unknown>[] = [];
let confirmCalls = 0;
let denyCalls = 0;
let denyAnswers: Answer<unknown>[];
let passkeyAnswer: Answer<unknown>;
let stepUpTotpCalls = 0;
let stepUpPasskeyCalls = 0;
let enrolled = { webauthn: false, totp: true };
let passkeyBrowser = false;
/** The read goes through the REAL client, over `fetch`, instead of `readAnswers`. */
let realRead = false;
const next = <T,>(list: Answer<T>[]): Promise<T> => (list.length > 1 ? list.shift()! : list[0]!)();

vi.mock("../app/api-client", async () => {
  const actual = await vi.importActual<typeof import("../app/api-client")>("../app/api-client");
  return {
    ...actual,
    apiConfigured: () => true,
    messageOf: (e: unknown) => (e as { message?: string }).message ?? String(e),
    webauthnAvailable: () => passkeyBrowser,
    assertPasskey: () => Promise.resolve({ id: "cred" }),
    auth: {
      desktopApproval: (...a: Parameters<typeof actual.auth.desktopApproval>) =>
        (realRead ? actual.auth.desktopApproval(...a) : next(readAnswers)),
      recoverDesktopApproval: (...a: Parameters<typeof actual.auth.recoverDesktopApproval>) =>
        (realRead ? actual.auth.recoverDesktopApproval(...a) : next(readAnswers)),
      confirmDesktopApproval: (...a: Parameters<typeof actual.auth.confirmDesktopApproval>) => {
        confirmCalls += 1;
        return realRead ? actual.auth.confirmDesktopApproval(...a) : next(confirmAnswers);
      },
      denyDesktopApproval: (...a: Parameters<typeof actual.auth.denyDesktopApproval>) => {
        denyCalls += 1;
        return realRead ? actual.auth.denyDesktopApproval(...a) : next(denyAnswers);
      },
      session: (...a: Parameters<typeof actual.auth.session>) => (realRead
        ? actual.auth.session(...a)
        : Promise.resolve({ user: { accountId: ACCT, email: "m@example.test", twofaEnrolled: enrolled }, scope: "full" })),
      stepUpRecoveryCode: actual.auth.stepUpRecoveryCode,
      stepUpTotp: (...a: Parameters<typeof actual.auth.stepUpTotp>) => {
        stepUpTotpCalls += 1;
        return realRead ? actual.auth.stepUpTotp(...a) : Promise.resolve({ ok: true as const });
      },
      stepUpWebauthnOptions: () => Promise.resolve({ options: {} }),
      stepUpWebauthnVerify: () => { stepUpPasskeyCalls += 1; return passkeyAnswer(); },
    },
  };
});

const { ApiError, apiOwnerBinding, bindApiOwner, blockApiOwner } = await import("../app/api-client");
const { markSessionAlive } = await import("@ohmail/app-logic/session/session-truth");
const { takeApprovalReturn, declinePending, rememberDecline, finishDecline } = await import("../app/(product)/approve/approval-return");
const refusal = (status: number, code: string): Error => new ApiError(status, code, `server words for ${code}`);
const claimed = () => Promise.reject(refusal(410, "approval_used"));
const busy = (): Error =>
  new ApiError(503, "db_busy", "busy", undefined, { coded: true, retryable: true, retryAfterMs: 20 });
const facts = (over: Record<string, unknown> = {}) => ({
  label: "studio-mac", platform: "Linux", ipClass: "203.0.x.x",
  requestedAt: new Date().toISOString(), expiresIn: 300, approved: false, ...over,
});

/** What the real client sent, and what answered it; `cookie` stands in for the answer's `Set-Cookie`. */
type Wire = { status: number; body?: unknown; cookie?: string; account?: string };
let sent: string[] = [];
let fetchBefore: typeof fetch | null = null;
function wire(route: (method: string, url: string, body?: BodyInit | null) => Wire | Promise<Wire>): void {
  fetchBefore ??= globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sent.push(`${method} ${url}`);
    const w = await route(method, url, init?.body);
    if (w.cookie) document.cookie = w.cookie;
    return new Response(w.body === undefined ? null : JSON.stringify(w.body), {
      status: w.status,
      headers: { "content-type": "application/json", ...(w.account ? { "x-ohmail-account": w.account } : {}) },
    });
  }) as typeof fetch;
}
const READ = `/api/auth/desktop-approval/${ID}`;
const UNAUTHORIZED: Wire = { status: 401, body: { error: { code: "unauthorized", message: "authentication required" } } };
const REFRESH_MISSING: Wire = { status: 401, body: { error: { code: "refresh_missing", message: "missing refresh token" } } };
const session = (accountId: string, scope = "full") => ({
  user: { userId: `usr-${accountId}`, accountId, email: "m@example.test", displayName: "M", emailVerified: true,
    twofaEnrolled: { webauthn: false, totp: true, recoveryCodes: true } },
  scope,
});
const reads = (): string[] => sent.filter((s) => s.includes("/auth/desktop-approval/"));
const sessionAs = (accountId: string, email: string) => ({
  user: { ...session(accountId).user, email },
  scope: "full",
});
/** The fact that names the account the confirm binds, as the page says it (a tag of its line); "" while there is none. */
const ACCOUNT_LINE = messages.approve.signsIn.split("{email}")[0]!;
const accountFact = (el: HTMLElement): Element | undefined =>
  [...el.querySelectorAll("span")].find((s) => (s.textContent ?? "").startsWith(ACCOUNT_LINE));
const accountLine = (el: HTMLElement): string => accountFact(el)?.textContent ?? "";
/** The page's done sentence: its closing full stop is the page's dot, drawn, not written. */
const DONE = messages.approve.doneTitle.replace(/\.$/, "");
/** The one step-up dialog over the page, and its code's field. */
const dialog = (el: HTMLElement): Element | null => el.querySelector('[role="dialog"]');
const codeField = (el: HTMLElement): HTMLInputElement | null => el.querySelector<HTMLInputElement>('[role="dialog"] input');
/** An answer the case releases when it chooses: the settle is caught while it is in flight. */
function held<T>(): { promise: Promise<T>; release: (v: T) => void } {
  let release!: (v: T) => void;
  const promise = new Promise<T>((r) => { release = r; });
  return { promise, release };
}
/** Both spellings of the dead end: the client's literal and the catalogue's. */
const LOST = /lost the name of the account|lost track of which account/;
/** Module state the real client keeps between cases: the binding, the jar, the death latch. */
function clearClientState(): void {
  for (const name of ["__Host-tf_owner", "__Host-tf_csrf"]) document.cookie = `${name}=; path=/; Secure; max-age=0`;
  localStorage.removeItem("ohmail.session.mintedAt");
  // AFTER the jar is empty: a revival over a marker arms a renewal that fires in the next case.
  markSessionAlive();
  bindApiOwner(null);
  if (fetchBefore) { globalThis.fetch = fetchBefore; fetchBefore = null; }
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
beforeEach(() => {
  clearClientState();
  sent = [];
  replaced.length = 0;
  readAnswers = [() => Promise.resolve(facts())];
  confirmAnswers = [() => Promise.resolve({ approved: true })];
  denyAnswers = [() => Promise.resolve({ denied: true })];
  passkeyAnswer = () => Promise.resolve({ ok: true });
  confirmCalls = 0; denyCalls = 0; stepUpTotpCalls = 0; stepUpPasskeyCalls = 0;
  enrolled = { webauthn: false, totp: true };
  passkeyBrowser = false;
  realRead = false;
  sessionStorage.clear();
});
afterEach(async () => {
  if (root) { const r = root; await act(async () => { r.unmount(); }); root = null; }
  host?.remove();
  host = null;
  finishDecline(ID);
  clearClientState();
});

async function waitFor(predicate: () => boolean, what: string, timeout = 3000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  }
  throw new Error(`timed out waiting for: ${what}; saw: ${host?.textContent}`);
}

async function mount(request = ID, locale: "en" | "de" = "en", firstScreen = false, phone = false): Promise<HTMLDivElement> {
  const words = locale === "de" ? de : messages;
  const { ApproveRoute } = await import("../app/(product)/approve/ApproveRoute.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale, messages: firstScreen ? firstScreenCatalog(words) : words, timeZone: "UTC", children: h(ApproveRoute, { request, phone }),
    }));
  });
  return host;
}

function button(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...el.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim().startsWith(label));
  if (found.length !== 1) throw new Error(`expected one "${label}" button, found ${found.length}`);
  return found[0]!;
}
const press = async (b: HTMLButtonElement): Promise<void> => { await act(async () => { b.click(); }); };

describe("the page names the account the confirm signs in to", () => {
  it("shows this browser's own signed-in address beside the computer, as Settings does", async () => {
    const el = await mount();
    await waitFor(() => accountLine(el) !== "", "the account line");
    expect(accountLine(el)).toBe(messages.approve.signsIn.replace("{email}", "m@example.test"));
  });
});

describe("the page names the computer and asks once", () => {
  it("shows the label, the platform and the network class — no address — and one press confirms", async () => {
    readAnswers.push(claimed);
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    // The sentence names the computer; its platform and where it asked from are the line's facts.
    expect(el.textContent).toContain(messages.approve.titleOn.replace("<name>{computer}</name>.", "studio-mac"));
    expect(el.textContent).toContain("Linux");
    expect(el.textContent).toContain("Requested just now from 203.0.x.x");
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(DONE), "done");
    expect(confirmCalls).toBe(1);
    expect(replaced).toEqual([]);
  });

  it("Not me ends the request", async () => {
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Not me"));
    await waitFor(() => el.textContent!.includes("Not signed in"), "denied");
    expect(denyCalls).toBe(1);
    expect(confirmCalls).toBe(0);
  });
});

describe("the page says when the computer asked from another network", () => {
  /** The page's own warning (the dialog's refusals are its own). */
  const networkLine = (el: HTMLElement): Element | null =>
    [...el.querySelectorAll('[role="alert"]')].find((a) => a.closest('[role="dialog"]') === null) ?? null;
  const follows = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it("a request from another network is said as the page's warning, read before the facts and before Confirm", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different" }))];
    const el = await mount();
    await waitFor(() => accountLine(el) !== "", "the account line");
    const line = networkLine(el);
    expect(line, "no line for a request from another network").not.toBeNull();
    // True of every `different`: another address (over IPv6, another /64), or the other address family.
    expect(line!.textContent).toBe("This request came from a different network address than this browser.");
    const account = accountFact(el)!;
    expect(follows(line!, account), "the warning comes after the account line").toBe(true);
    expect(follows(line!, button(el, "Confirm")), "the warning comes after Confirm").toBe(true);
  });

  it("says it in German on a German page", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different" }))];
    const el = await mount(ID, "de");
    await waitFor(() => networkLine(el) !== null, "the line");
    expect(networkLine(el)!.textContent).toBe("Diese Anfrage kam von einer anderen Netzwerkadresse als dieser Browser.");
  });

  it("checks the device code before offering a browser code and recovers a committed retry", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [
      () => Promise.resolve(facts({ network: "different", bindingRequired: true, browserCodeAvailable: true })),
      () => Promise.resolve(facts({ approved: true, browserCode })),
    ];
    confirmAnswers = [() => Promise.reject(busy()), () => Promise.resolve({ approved: true })];
    const el = await mount();
    await waitFor(() => networkLine(el) !== null, "the warning");
    expect(button(el, "Confirm").disabled).toBe(true);
    const input = el.querySelector<HTMLInputElement>("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, "1".repeat(6)); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(browserCode), "recovered code");
    expect(confirmCalls).toBe(2);
  });

  it("keeps the code visible while the device has not claimed it", async () => {
    const browserCode = "7".repeat(6);
    let polls = 0;
    readAnswers = [
      () => Promise.resolve(facts({ network: "different", browserCodeAvailable: true })),
      () => { polls++; return Promise.resolve(facts({ approved: true })); },
    ];
    confirmAnswers = [() => Promise.resolve({ approved: true, browserCode })];
    const el = await mount();
    await press(button(el, "Confirm"));
    await waitFor(() => polls > 0, "follow-up read");
    expect(el.textContent!.includes(browserCode)).toBe(true);
    expect(el.textContent!.includes(DONE)).toBe(false);
  });

  it("restores the code on reload and finishes when the app signs in", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })),
      () => Promise.resolve(facts({ approved: true, browserCode })),
      () => Promise.reject(refusal(410, "approval_used")),
    ];
    const el = await mount();
    expect(el.textContent!.includes(browserCode)).toBe(true);
    await waitFor(() => el.textContent!.includes(DONE), "signed in");
    expect(el.textContent!.includes(browserCode)).toBe(false);
    expect(confirmCalls).toBe(0);
  });

  it("lets the person copy the code before closing the phone browser", async () => {
    const browserCode = "7".repeat(6);
    const writeText = vi.fn(async (_text: string) => {});
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      readAnswers = [() => Promise.resolve(facts({ platform: "Android", approved: true, browserCodePending: true })),
        () => Promise.resolve(facts({ approved: true, browserCode }))];
      const el = await mount();
      expect(writeText).not.toHaveBeenCalled();
      await press(button(el, "Copy code"));
      expect(writeText.mock.calls[0]?.[0] === browserCode).toBe(true);
      expect(el.textContent).toContain("Paste");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("shows the browser code only after confirming a supported cross-network request", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [() => Promise.resolve(facts({ network: "different", codeRequired: true, browserCodeAvailable: true }))];
    confirmAnswers = [() => Promise.resolve({ approved: true, browserCode })];
    const el = await mount();
    await waitFor(() => networkLine(el) !== null, "the warning");
    expect(el.querySelector("input")).toBeNull();
    expect(el.textContent!.includes(browserCode)).toBe(false);
    expect(button(el, "Confirm").disabled).toBe(false);
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(browserCode), "the browser code");
    expect(el.textContent!.includes(DONE)).toBe(false);
    expect(confirmCalls).toBe(1);
  });

  it("keeps a different network blocked even when a device code is required", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different", codeRequired: true }))];
    const el = await mount();
    await waitFor(() => networkLine(el) !== null, "the warning");
    expect(networkLine(el)?.textContent).toBe(messages.approve.otherNetwork);
    expect(el.querySelector('input[inputmode="numeric"]')).toBeNull();
    expect(button(el, "Confirm").disabled).toBe(true);
    await press(button(el, "Confirm"));
    expect(confirmCalls).toBe(0);
    expect(dialog(el)).toBeNull();
  });

  it.each([
    ["iOS", "de", "Auf diesem Gerät anmelden", "ohmail-App"],
    ["Android", "en", "Sign in on this device", "ohmail app"],
    ["Linux", "en", "Sign in to ohmail on this computer", "ohmail app"],
    ["Windows", "de", "Auf diesem Computer bei ohmail anmelden", "ohmail-App"],
  ] as const)("names the device and the pairing code on %s in %s", async (platform, locale, title, source) => {
    readAnswers = [() => Promise.resolve(facts({ platform, network: "same", codeRequired: true }))];
    const el = await mount(ID, locale);
    await waitFor(() => el.querySelector("input") !== null, "device code");
    expect(el.textContent).toContain(title);
    expect(el.querySelector("input")?.getAttribute("aria-label")).toContain(source);
    expect(el.textContent).not.toMatch(/authenticator|authentifikator/i);
  });

  it("allows the same network after entering the code shown by the device", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "same", codeRequired: true }))];
    confirmAnswers = [() => Promise.resolve({ approved: true })];
    const el = await mount();
    await waitFor(() => el.querySelector("input") !== null, "the code prompt");
    expect(networkLine(el)).toBeNull();
    const input = el.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
    expect(input).not.toBeNull();
    expect(button(el, "Confirm").disabled).toBe(true);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, "1".repeat(6)); input!.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(button(el, "Confirm"));
    expect(confirmCalls).toBe(1);
  });

  it("warns before confirming an older app on a different network without a code", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different", legacyApproval: true }))];
    readAnswers.push(claimed);
    const el = await mount();
    await waitFor(() => networkLine(el) !== null, "the warning");
    expect(networkLine(el)?.textContent).toBe(messages.approve.otherNetwork);
    expect(el.textContent).toContain(messages.approve.onlyYours);
    expect(el.querySelector("input")).toBeNull();
    expect(button(el, "Confirm").disabled).toBe(false);
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(DONE), "done");
    expect(confirmCalls).toBe(1);
  });

  it("the line stays on screen and a different network cannot open the factor prompt", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different", browserCodeAvailable: false }))];
    confirmAnswers = [() => Promise.reject(refusal(403, "step_up_required")), () => Promise.resolve({ approved: true })];
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    expect(button(el, "Confirm").disabled).toBe(true);
    expect(confirmCalls).toBe(0);
    expect(dialog(el)).toBeNull();
    expect(networkLine(el)?.textContent).toBe(messages.approve.otherNetwork);
  });

  it.each([
    ["the same network", { network: "same" }],
    ["an unknown network", { network: "unknown" }],
    ["an answer without the word", {}],
  ])("%s shows no line", async (_what, over) => {
    readAnswers = [() => Promise.resolve(facts(over))];
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    expect(networkLine(el)).toBeNull();
  });

  it("a request on another network can still be denied", async () => {
    readAnswers = [() => Promise.resolve(facts({ network: "different" }))];
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Not me"));
    expect(denyCalls).toBe(1);
    expect(confirmCalls).toBe(0);
  });
});

describe("the hosted build's page", () => {
  it("is the confirm page for a request id (the self-hosted build's refusal is approve-self-host.test.tsx)", async () => {
    const { default: ApprovePage } = await import("../app/(product)/approve/page.js");
    const page = await ApprovePage({ searchParams: Promise.resolve({ request: ID }) });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(h(NextIntlClientProvider, { locale: "en", messages, timeZone: "UTC", children: page }));
    });
    await waitFor(() => host!.textContent!.includes("studio-mac"), "the request");
    expect(host!.textContent).toContain(messages.approve.titleOn.replace("<name>{computer}</name>.", "studio-mac"));
    expect(host!.textContent).not.toContain(messages.approve.notOffered);
    expect(button(host!, "Confirm")).toBeTruthy();
  });
});

describe("approval remains under the person’s control", () => {
  const installed = { network: "same", codeRequired: true, stepUpRequired: false };
  const phone = { network: "same", platform: "Android" };

  it.each(["submit", "session change"])("drops the old recovery form on %s and checks the new account", async event => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    const second = held<Wire>();
    let switched = false;
    wire((_m, url) => {
      if (url === "/api/auth/session") return switched ? second.promise : { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts(switched ? {} : { proofReturn: "manual", stepUpRequired: true }) };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await press(button(el, messages.stepUp.useRecovery));
    const input = el.querySelector("input")!;
    const value = "r".repeat(12);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe(value);
    expect(accountLine(el)).toContain(session(ACCT).user.email);
    switched = true;
    document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
    if (event === "submit") await press(button(el, "Confirm"));
    else await act(async () => { window.dispatchEvent(new Event("ohmail.session-changed")); });
    expect(el.querySelector("input")).toBeNull();
    expect(el.textContent).not.toContain(session(ACCT).user.email);
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(sent.some(line => line.includes("/step-up/") || line.endsWith("/confirm"))).toBe(false);
    await act(async () => { second.release({ status: 200, body: sessionAs(OTHER, "new@post.example") }); });
    await waitFor(() => accountLine(el).includes("new@post.example"), "the newly checked account");
    expect(apiOwnerBinding()).toEqual({ kind: "bound", owner: OTHER });
    expect(el.querySelector("input")).toBeNull();
    expect(button(el, "Not me").disabled).toBe(false);
    expect(confirmCalls).toBe(0);
  });

  it("returns from sign-in to decline the same request when renewal has ended for good", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=stale; path=/; Secure";
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts({ platform: "Android" }) };
      if (url === "/auth/refresh") return REFRESH_MISSING;
      return UNAUTHORIZED;
    });
    const el = await mount(ID, "en", false, true);
    await press(button(el, "Not me"));
    expect(sent).toContain("POST /auth/refresh");
    expect(replaced).toEqual(["/login"]);
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}&device=phone`);
    expect(takeApprovalReturn()).toBeNull();
    expect(el.textContent).not.toContain(messages.approve.tryDeclineAgain);
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(confirmCalls).toBe(0);
  });

  it.each([
    ["read", 429], ["recovery", 429], ["read", 502], ["recovery", 503],
  ] as const)("keeps Not me when the %s returns %s", async (stage, status) => {
    const fail = () => Promise.reject(refusal(status, status === 429 ? "rate_limited" : "unavailable"));
    readAnswers = stage === "read" ? [fail] : [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })), fail,
    ];
    const el = await mount();
    await press(button(el, "Not me"));
    expect(el.textContent).toContain(messages.approve.deniedTitle);
    expect(denyCalls).toBe(1);
    expect(confirmCalls).toBe(0);
  });

  it("stops a busy first read when the person declines", async () => {
    const read = vi.fn(() => Promise.reject(busy()));
    readAnswers = [read];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const el = await mount();
      expect(el.textContent).toContain("The server is busy");
      await press(button(el, "Not me"));
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(el.textContent).toContain(messages.approve.deniedTitle);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never paints digits that expired during recovery", async () => {
    const reply = held<unknown>();
    readAnswers = [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true, expiresIn: 1 })),
      () => reply.promise,
    ];
    const el = await mount();
    const added: Node[] = [];
    const observer = new MutationObserver(changes => changes.forEach(c => added.push(...c.addedNodes)));
    observer.observe(el, { childList: true, subtree: true });
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
    try {
      await act(async () => { reply.release(facts({ approved: true, expiresIn: 0, browserCode: "7".repeat(6) })); });
      expect(added.some(n => n.textContent?.includes("7".repeat(6)))).toBe(false);
      expect(el.textContent).toContain(messages.approve.expired);
    } finally {
      now.mockRestore();
      observer.disconnect();
    }
  });

  it.each([
    ["read, account change, listener", async () => {
      readAnswers = [async () => {
        document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
        return facts();
      }];
      const el = await mount();
      expect(accountLine(el)).toBe("");
      expect(el.querySelectorAll("button")).toHaveLength(0);
      expect(el.textContent).toContain(messages.session.refusedOwnerMismatch);
    }],
    ["decline, expired session, sign-in, decline retry", async () => {
      const { markSessionDead } = await import("@ohmail/app-logic/session/session-truth");
      denyAnswers = [
        async () => { markSessionDead(); throw refusal(401, "unauthorized"); },
        async () => ({ denied: true }),
      ];
      const first = await mount();
      await press(button(first, "Not me"));
      expect(replaced).toEqual(["/login"]);
      const back = takeApprovalReturn();
      expect(back).toBe(`/approve?request=${ID}`);
      await act(async () => { root!.unmount(); });
      first.remove();
      markSessionAlive();
      const el = await mount(new URL(back!, location.origin).searchParams.get("request")!);
      expect(el.textContent).not.toContain(messages.approve.confirm);
      expect(el.querySelectorAll("button")).toHaveLength(1);
      await press(button(el, "Not me"));
      expect(el.textContent).toContain(messages.approve.deniedTitle);
      expect(denyCalls).toBe(2);
      expect(declinePending(ID)).toBe(false);
      expect(takeApprovalReturn()).toBeNull();
    }],
    ["verification, account change, late refusal", async () => {
      realRead = true;
      let account = ACCT;
      const verify = held<Wire>();
      document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
      document.cookie = "__Host-tf_csrf=first; path=/; Secure";
      wire((_m, url) => {
        if (url === "/api/auth/session") return { status: 200, body: sessionAs(account, `${account}@post.example`), account };
        if (url === READ) return { status: 200, body: facts(account === ACCT ? { proofReturn: "manual", stepUpRequired: true } : {}), account };
        if (url.endsWith("/step-up/recovery-code")) return verify.promise;
        return UNAUTHORIZED;
      });
      const el = await mount();
      await press(button(el, messages.stepUp.useRecovery));
      const input = el.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "r".repeat(12));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await press(button(el, "Confirm"));
      expect(sent.some(line => line.endsWith("/step-up/recovery-code"))).toBe(true);
      account = OTHER;
      document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
      await act(async () => { window.dispatchEvent(new Event("ohmail.session-changed")); });
      expect(accountLine(el)).toContain(`${OTHER}@post.example`);
      await act(async () => { verify.release({ status: 200, body: { ok: true }, account: ACCT }); });
      expect(accountLine(el)).toContain(`${OTHER}@post.example`);
      expect(button(el, "Not me").disabled).toBe(false);
      expect(button(el, "Confirm").disabled).toBe(false);
    }],
    ["decline, session recheck, successful retry, late sign-out", async () => {
      const { auth } = await import("../app/api-client");
      denyAnswers = [async () => { throw refusal(0, "owner_absent"); }, async () => ({ denied: true })];
      const el = await mount();
      const reply = held<void>();
      const read = auth.session;
      const sessionRead = vi.spyOn(auth, "session").mockImplementationOnce(async opts => {
        await reply.promise;
        return { ...await read(opts), scope: "enrollment" as const };
      });
      try {
        await press(button(el, "Not me"));
        expect(sessionRead).toHaveBeenCalledTimes(1);
        await press(button(el, "Not me"));
        expect(el.textContent).toContain(messages.approve.deniedTitle);
        await act(async () => { reply.release(); });
        expect(replaced).toEqual([]);
        expect(takeApprovalReturn()).toBeNull();
        expect(sessionRead.mock.calls[0]![0]?.signal?.aborted).toBe(true);
      } finally {
        sessionRead.mockRestore();
      }
    }],
  ] as const)("approval event order · %s", async (_name, run) => {
    await run();
    expect(confirmCalls).toBe(0);
  });

  it.each([
    ["en", "ohcal"], ["de", "ohcal-preview"], ["de", "ohmail"], ["en", "ohmail-preview"],
  ] as const)("names the app throughout the phone approval in %s for %s", async (locale, scheme) => {
    const app = scheme.split("-")[0]!;
    readAnswers = [async () => facts({ ...phone, proofReturn: scheme, scope: app === "ohcal" ? "calendar" : undefined, label: "Mila" })];
    const el = await mount(ID, locale, true, true);
    expect(el.textContent).toContain(locale === "de" ? `Auf Mila bei ${app} anmelden` : `Sign in to ${app} on Mila`);
    expect(el.textContent).not.toContain(app === "ohcal" ? "ohmail" : "ohcal");
  });

  it.each(["en", "de"] as const)("names ohcal on the self-hosted phone prompt in %s", async locale => {
    readAnswers = [async () => facts({ ...phone, scope: "calendar", label: "ohcal · Android", network: "different", bindingRequired: true, browserCodeAvailable: true })];
    const el = await mount(ID, locale, true, true);
    expect(el.textContent).toContain(locale === "de" ? "Auf Android bei ohcal anmelden" : "Sign in to ohcal on Android");
    expect(el.textContent).not.toContain("ohmail");
  });

  it.each([["en", "#returned"], ["de", ""]] as const)("names ohcal during phone return in %s", async (locale, hash) => {
    readAnswers = [
      async () => facts({ ...phone, scope: "calendar", approved: true, browserCodePending: true }),
      async () => facts({ browserCode: "7".repeat(6) }),
    ];
    window.history.replaceState(null, "", location.pathname + hash);
    try {
      const el = await mount(ID, locale, true, true);
      expect(el.textContent).toContain(locale === "de" ? "Gib diesen Code in ohcal ein" : "ohcal opens automatically");
      expect(el.textContent).not.toContain("ohmail");
    } finally {
      window.history.replaceState(null, "", location.pathname);
    }
  });

  it.each([
    ["ohcal", "Mila"], [undefined, "ohcal · Mila"], ["ohcal-preview", "ohcal"],
  ])("ignores an unscoped calendar claim from %s and %s", async (proofReturn, label) => {
    readAnswers = [async () => facts({ ...phone, proofReturn, label })];
    const el = await mount(ID, "en", true, true);
    expect(el.textContent).toContain("Sign in to ohmail on");
    expect(el.textContent).not.toContain("ohcal");
  });

  it.each(["en", "de"] as const)("shows only calendar access on the installed phone in %s", async locale => {
    readAnswers = [async () => facts({ ...phone, ...installed, label: "Mila", scope: "calendar", totpProof: "proof" })];
    const el = await mount(ID, locale, true, true);
    expect(el.textContent).toContain(locale === "de" ? "Nur Kalender" : "Calendar only");
    expect(el.textContent).toContain("ohcal");
    expect(el.textContent).not.toContain("ohmail");
    await press(button(el, (locale === "de" ? de : messages).approve.useAuthenticator));
    expect(el.textContent).toContain("ohcal");
    expect(el.textContent).not.toContain("ohmail");
  });

  it.each(["busy retry", "passkey", "proof"])("checks for a decline before the storage event at %s", async stage => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    const late = held<void>();
    const hand = vi.spyOn(await import("../app/(product)/approve/hand-over"), "handOver").mockReturnValue(true);
    const posts = () => sent.filter(path => path === `POST ${READ}/confirm`).length;
    passkeyBrowser = true;
    passkeyAnswer = async () => { await late.promise; return { ok: true }; };
    const signedIn = session(ACCT);
    signedIn.user.twofaEnrolled.webauthn = true;
    wire(async (_method, url) => {
      if (url === "/api/auth/session") return { status: 200, body: signedIn };
      if (url === READ) return { status: 200, body: facts({ network: "same", proofReturn: "manual", stepUpRequired: stage === "passkey" }) };
      if (url !== READ + "/confirm") return UNAUTHORIZED;
      if (stage === "busy retry" && posts() === 1) return { status: 503, body: { error: { code: "db_busy", message: "busy" } } };
      if (stage === "proof") await late.promise;
      return { status: 200, body: { approved: true, browserCode: "8".repeat(6) } };
    });
    const el = await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      if (stage === "passkey") {
        await press([...el.querySelectorAll("button")].find(b => /passkey/i.test(b.textContent ?? ""))!);
        expect(stepUpPasskeyCalls).toBe(1);
      } else {
        await press(button(el, "Confirm"));
        expect(posts()).toBe(1);
        if (stage === "busy retry") expect(el.textContent).toContain("The server is busy");
      }
      rememberDecline(ID);
      await act(async () => { late.release(); await vi.advanceTimersByTimeAsync(2000); });
      expect(posts()).toBe(stage === "passkey" ? 0 : 1);
      expect(hand).not.toHaveBeenCalled();
      expect(el.textContent).not.toContain("8".repeat(6));
      expect(el.querySelectorAll("button")).toHaveLength(1);
      expect(button(el, "Not me").disabled).toBe(false);
    } finally {
      hand.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(["local", "both"])("keeps the decline when %s storage is full and the session ends", async blocked => {
    const { markSessionDead } = await import("@ohmail/app-logic/session/session-truth");
    const { resetDurabilityForTest } = await import("@ohmail/app-logic/storage/durable");
    const set = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage || blocked === "both") throw new DOMException("Full", "QuotaExceededError");
      set.call(this, key, value);
    });
    try {
      denyAnswers = [async () => { markSessionDead(); throw refusal(401, "unauthorized"); }];
      const first = await mount();
      await press(button(first, "Not me"));
      expect(denyCalls).toBe(1);
      if (blocked === "both") {
        expect(replaced).toEqual([]);
        expect(first.textContent).toContain("in a few minutes");
        expect(first.textContent).not.toContain(messages.approve.confirm);
        return;
      }
      expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
      await act(async () => { root!.unmount(); });
      first.remove();
      markSessionAlive();
      const el = await mount();
      expect(el.textContent).not.toContain(messages.approve.confirm);
      denyAnswers = [async () => ({ denied: true })];
      await press(button(el, "Not me"));
      expect(el.textContent).toContain(messages.approve.deniedTitle);
      expect(declinePending(ID)).toBe(false);
    } finally {
      write.mockRestore();
      resetDurabilityForTest();
    }
  });

  it.each(["approval_denied", "approval_used"])("shows the server result after another tab finishes with %s", async code => {
    const el = await mount();
    const changed = () => act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.approve.decline." + ID }));
    });
    rememberDecline(ID);
    await changed();
    expect(el.textContent).not.toContain(messages.approve.confirm);
    readAnswers = [async () => { throw refusal(410, code); }];
    finishDecline(ID);
    await changed();
    expect(el.textContent).toContain(code === "approval_denied" ? messages.approve.deniedTitle : messages.approve.late);
    expect(el.textContent).not.toContain(messages.approve.declineFailed);
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(denyCalls).toBe(0);
  });

  it("keeps the decline action with only the initial German words", async () => {
    readAnswers = [() => Promise.resolve(facts({ proofReturn: "manual", stepUpRequired: true }))];
    const el = await mount(ID, "de", true);
    expect(el.textContent).toContain("studio-mac");
    await press(button(el, de.approve.deny));
    expect(denyCalls).toBe(1);
    expect(el.textContent).toContain(de.approve.deniedTitle);
    expect(confirmCalls).toBe(0);
  });

  it("a late request read cannot reopen a decline", async () => {
    const read = held<unknown>();
    readAnswers = [() => read.promise];
    const el = await mount();
    await press(button(el, "Not me"));
    await act(async () => { read.release(facts({ approved: true })); });
    expect(denyCalls).toBe(1);
    expect(el.textContent).toContain(messages.approve.deniedTitle);
    expect(el.textContent).not.toContain(DONE);
  });

  it("opening another request in the same tab drops the previous device even if the new read fails", async () => {
    const el = await mount();
    expect(el.textContent).toContain("studio-mac");
    readAnswers = [() => Promise.reject(refusal(410, "approval_expired"))];
    const { ApproveRoute } = await import("../app/(product)/approve/ApproveRoute.js");
    await act(async () => {
      root!.render(h(NextIntlClientProvider, {
        locale: "en", messages, timeZone: "UTC", children: h(ApproveRoute, { request: ID.replace(/^4/, "5") }),
      }));
    });
    expect(el.textContent).toContain(messages.approve.expired);
    expect(el.textContent).not.toContain("studio-mac");
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("keeps a phone request about this device through a slow read and a decline", async () => {
    const read = held<unknown>();
    readAnswers = [() => read.promise];
    const el = await mount(ID, "en", true, true);
    expect(el.textContent).toContain("Sign in on this device");
    await press(button(el, "Not me"));
    await act(async () => { read.release(facts(phone)); });
    expect(el.textContent).toContain(messages.approve.phoneReturn);
    expect(el.textContent).not.toContain("computer");
  });

  it.each(["read", "recover"])("a failed %s leaves a way to decline or reload", async stage => {
    readAnswers = stage === "read" ? [() => Promise.reject(busy())] : [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })),
      () => Promise.reject(new TypeError("offline")),
    ];
    const el = await mount();
    await waitFor(() => el.textContent!.includes(messages.approve.signInUnchecked), "reload guidance");
    expect(el.textContent).not.toContain(messages.approve.confirm);
    await press(button(el, "Not me"));
    expect(denyCalls).toBe(1);
    expect(el.textContent).toContain(messages.approve.deniedTitle);
  });

  it("an expired decline ends even if the original read is still pending", async () => {
    const read = held<unknown>();
    readAnswers = [() => read.promise];
    denyAnswers = [() => Promise.reject(refusal(410, "approval_expired"))];
    const el = await mount();
    await press(button(el, "Not me"));
    expect(el.textContent).toContain(messages.approve.expired);
    await act(async () => { read.release(facts()); });
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("a late confirmation cannot reopen an expired request", async () => {
    const confirm = held<unknown>();
    readAnswers = [() => Promise.resolve(facts({ expiresIn: 1 }))];
    confirmAnswers = [() => confirm.promise];
    const el = await mount();
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(messages.approve.expired), "expiry");
    await act(async () => { confirm.release({ approved: true }); });
    expect(el.textContent).toContain(messages.approve.expired);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("a poll refused for a different account removes the fallback and the actions", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })),
      () => Promise.resolve(facts({ approved: true, browserCode })),
      () => Promise.reject(refusal(0, "owner_mismatch")),
    ];
    const el = await mount();
    expect(el.textContent).toContain(browserCode);
    await waitFor(() => !el.textContent!.includes(browserCode), "withdraw the digits");
    expect(el.textContent).toContain(messages.session.refusedOwnerMismatch);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("a decline refused for another account gives account guidance without a retry", async () => {
    denyAnswers = [() => Promise.reject(refusal(0, "owner_mismatch"))];
    const el = await mount();
    await press(button(el, "Not me"));
    expect(el.textContent).toContain(messages.session.refusedOwnerMismatch);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("a session change hides the digits but keeps the pending request revocable", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })),
      () => Promise.resolve(facts({ approved: true, browserCode })),
      () => Promise.resolve(facts({ approved: true, confirmedElsewhere: true })),
    ];
    const el = await mount();
    expect(el.textContent).toContain(browserCode);
    await waitFor(() => !el.textContent!.includes(browserCode), "withdraw the digits");
    expect(el.textContent).toContain(messages.approve.confirmedElsewhere);
    await press(button(el, "Not me"));
    expect(denyCalls).toBe(1);
  });

  async function start(client: typeof installed | typeof phone) {
    readAnswers = [() => Promise.resolve(facts(client))];
    const el = await mount();
    if ("codeRequired" in client) {
      const input = el.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5".repeat(6));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await press(button(el, "Confirm"));
    expect(confirmCalls).toBe(1);
    return el;
  }

  for (const client of [installed, phone]) {
    const name = "codeRequired" in client ? "installed app" : "self-hosted phone";
    it(name + ": decline beats an outstanding confirmation", async () => {
      const confirm = held<unknown>();
      confirmAnswers = [() => confirm.promise];
      const el = await start(client);
      await press(button(el, "Not me"));
      expect(denyCalls).toBe(1);
      await act(async () => { confirm.release({ approved: true }); });
      expect(el.textContent).toContain(messages.approve.deniedTitle);
      expect(el.textContent).not.toContain(DONE);
    });

    it(name + ": confirmation is still revocable until the claim", async () => {
      const el = await start(client);
      expect(el.textContent).not.toContain(DONE);
      await press(button(el, "Not me"));
      expect(denyCalls).toBe(1);
      expect(el.textContent).toContain(messages.approve.deniedTitle);
    });
  }

  it.each(["en", "de"] as const)("a lost decline gives device sign-out instructions in %s", async locale => {
    const words = locale === "de" ? de.approve : messages.approve;
    denyAnswers = [() => Promise.reject(refusal(410, "approval_used"))];
    const el = await mount(ID, locale);
    await press(button(el, words.deny));
    expect(el.textContent).toContain(words.doneTitle.replace(/\.$/, ""));
    expect(el.textContent).toContain(locale === "de" ? "Einstellungen" : "Settings");
    expect(el.textContent).toContain(locale === "de" ? "Geräte" : "Devices");
    expect(el.textContent).toMatch(/sign .*out|abmelden/i);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("an expired decline cannot be retried", async () => {
    denyAnswers = [() => Promise.reject(refusal(410, "approval_expired"))];
    const el = await mount();
    await press(button(el, "Not me"));
    expect(el.textContent).toContain(messages.approve.expired);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("Not me stops confirmation", () => {
  const automatic = { proofReturn: "manual", network: "same" };
  it("ignores a passkey that succeeds while the decline is pending", async () => {
    enrolled = { webauthn: true, totp: true };
    passkeyBrowser = true;
    const factor = held<unknown>();
    const decline = held<unknown>();
    passkeyAnswer = () => factor.promise;
    denyAnswers = [() => decline.promise];
    readAnswers = [() => Promise.resolve(facts({ ...automatic, stepUpRequired: true }))];
    const el = await mount();
    await press([...el.querySelectorAll("button")].find(b => /passkey/i.test(b.textContent ?? ""))!);
    expect(stepUpPasskeyCalls).toBe(1);
    await press(button(el, "Not me"));
    expect(denyCalls).toBe(1);
    await act(async () => { factor.release({ ok: true }); });
    expect(confirmCalls).toBe(0);
    await act(async () => { decline.release({ denied: true }); });
    expect(el.textContent).toContain("Not signed in");
  });

  it("cancels a busy retry and ignores a late answer", async () => {
    readAnswers = [() => Promise.resolve(facts(automatic))];
    confirmAnswers = [() => Promise.reject(busy()), () => Promise.resolve({ approved: true })];
    const el = await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await press(button(el, "Confirm"));
      expect(el.textContent).toContain("The server is busy");
      await press(button(el, "Not me"));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    } finally {
      vi.useRealTimers();
    }
    expect(denyCalls).toBe(1);
    expect(confirmCalls).toBe(1);
    expect(el.textContent).toContain("Not signed in");
  });

  it("discards a late proof even when the decline fails", async () => {
    const confirm = held<unknown>();
    readAnswers = [() => Promise.resolve(facts(automatic))];
    confirmAnswers = [() => confirm.promise];
    denyAnswers = [() => Promise.reject(refusal(503, "unavailable"))];
    const el = await mount();
    await press(button(el, "Confirm"));
    await press(button(el, "Not me"));
    const browserCode = "8".repeat(6);
    await act(async () => { confirm.release({ approved: true, browserCode }); });
    expect(denyCalls).toBe(1);
    expect(el.textContent!.includes(browserCode)).toBe(false);
    expect(el.textContent!.includes(messages.approve.declineFailed)).toBe(true);
    expect(el.textContent!.includes(DONE)).toBe(false);
  });

  it.each(["request", "code", "handover"])("offers only a decline retry after failure on the %s page", async page => {
    const browserCode = "8".repeat(6);
    readAnswers = page === "request" ? [() => Promise.resolve(facts(automatic))] : [
      () => Promise.resolve(facts({ approved: true, browserCodePending: true })),
      () => Promise.resolve(facts({ approved: true, browserCode })),
    ];
    denyAnswers = [() => Promise.reject(refusal(503, "unavailable")), () => Promise.resolve({ denied: true })];
    if (page === "handover") window.history.replaceState(null, "", "#returned");
    try {
      const el = await mount();
      expect(el.textContent!.includes(browserCode)).toBe(page === "code");
      await press(button(el, "Not me"));
      expect(el.textContent!.includes(messages.approve.declineFailed)).toBe(true);
      expect(el.textContent!.includes(browserCode)).toBe(false);
      expect(el.textContent!.includes(messages.approve.confirm)).toBe(false);
      await press(button(el, "Not me"));
      expect(el.textContent).toContain("Not signed in");
      expect(denyCalls).toBe(2);
      expect(confirmCalls).toBe(0);
    } finally {
      if (page === "handover") window.history.replaceState(null, "", window.location.pathname);
    }
  });
});

describe("waiting for the app to claim", () => {
  it("a second session waits without a code until the app claims", async () => {
    const spent = held<unknown>();
    let polls = 0;
    readAnswers = [
      () => Promise.resolve(facts({ approved: true, confirmedElsewhere: true })),
      () => { polls++; return spent.promise.then(() => { throw refusal(410, "approval_used"); }); },
    ];
    const el = await mount();
    expect(el.textContent!.includes(messages.approve.confirmedElsewhere)).toBe(true);
    expect(el.textContent!.includes(DONE)).toBe(false);
    expect(el.textContent).not.toMatch(/\d{6}/);
    expect(polls).toBe(0);
    await waitFor(() => polls > 0, "the app claim");
    expect(el.textContent!.includes(DONE)).toBe(false);
    await act(async () => { spent.release(null); });
    expect(el.textContent).toContain(DONE);
    expect(confirmCalls).toBe(0);
  });

  it.each(["manual", undefined])("waits for a manual return even with capability %s", async proofReturn => {
    const browserCode = "7".repeat(6);
    readAnswers = [
      () => Promise.resolve(facts({ network: "same", proofReturn })),
      () => Promise.reject(refusal(410, "approval_used")),
    ];
    confirmAnswers = [() => Promise.resolve({ approved: true, browserCode })];
    const el = await mount();
    await press(button(el, "Confirm"));
    expect(el.textContent!.includes(browserCode)).toBe(true);
    expect(el.textContent!.includes(DONE)).toBe(false);
    await waitFor(() => el.textContent!.includes(DONE), "the app claim");
    expect(el.textContent!.includes(browserCode)).toBe(false);
  });
});

describe("an unverifiable network", () => {
  it.each(["en", "de"] as const)("explains how to continue before offering a factor in %s", async locale => {
    readAnswers = [() => Promise.resolve(facts({ proofReturn: "manual", network: "unknown", stepUpRequired: true }))];
    const el = await mount(ID, locale);
    const words = (locale === "de" ? de : messages).approve;
    expect(el.textContent!.includes(words.networkUnknown.replace(/\.$/, ""))).toBe(true);
    expect(el.querySelector("input")).toBeNull();
    expect(button(el, words.confirm).disabled).toBe(true);
    await press(button(el, words.deny));
    expect(confirmCalls).toBe(0);
    expect(denyCalls).toBe(1);
  });

  it("warns before confirming an older Cloud request without an app code", async () => {
    readAnswers = [() => Promise.resolve(facts({ legacyApproval: true, network: "unknown" }))];
    const el = await mount();
    expect(el.textContent!.includes(messages.approve.networkUnknown.replace(/\.$/, ""))).toBe(true);
    expect(button(el, "Confirm").disabled).toBe(true);
    expect(button(el, "Not me").disabled).toBe(false);
  });

  it("keeps the request when the network becomes unknown during confirmation", async () => {
    readAnswers = [() => Promise.resolve(facts({ proofReturn: "manual", network: "same" }))];
    confirmAnswers = [() => Promise.reject(refusal(403, "approval_network"))];
    const el = await mount();
    await press(button(el, "Confirm"));
    expect(el.textContent!.includes(messages.approve.networkUnknown.replace(/\.$/, ""))).toBe(true);
    expect(button(el, "Confirm").disabled).toBe(true);
    expect(button(el, "Not me").disabled).toBe(false);
  });
});

describe("a stale factor is asked for inline and the confirm retried", () => {
  it("asks once on the page and shows the fallback across networks", async () => {
    const browserCode = "7".repeat(6);
    readAnswers = [() => Promise.resolve(facts({ network: "different", proofReturn: "45678/" + "a".repeat(32), stepUpRequired: true }))];
    confirmAnswers = [() => Promise.resolve({ approved: true, browserCode })];
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    expect(dialog(el)).toBeNull();
    expect(el.querySelectorAll("input")).toHaveLength(1);
    const input = el.querySelector("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, "3".repeat(6)); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(stepUpTotpCalls).toBe(1);
    expect(confirmCalls).toBe(1);
    expect(el.textContent!.includes(browserCode)).toBe(true);
  });

  it("the six-digit arm: one code, then the confirm runs again by itself", async () => {
    confirmAnswers = [() => Promise.reject(refusal(403, "step_up_required")), () => Promise.resolve({ approved: true })];
    readAnswers.push(claimed);
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => dialog(el) !== null, "the inline prompt");
    expect(el.querySelector('input[type="password"]'), "a password was asked for").toBeNull();
    const input = codeField(el)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, "123456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await waitFor(() => el.textContent!.includes(DONE), "done after the factor");
    expect(stepUpTotpCalls).toBe(1);
    expect(confirmCalls).toBe(2);
    expect(replaced).toEqual([]);
  });

  it("the passkey arm: one touch, then the confirm runs again by itself", async () => {
    enrolled = { webauthn: true, totp: true };
    passkeyBrowser = true;
    confirmAnswers = [() => Promise.reject(refusal(403, "step_up_required")), () => Promise.resolve({ approved: true })];
    readAnswers.push(claimed);
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => dialog(el) !== null, "the inline prompt");
    const passkey = [...el.querySelectorAll("button")].find((b) => /passkey/i.test(b.textContent ?? ""))!;
    await press(passkey);
    await waitFor(() => el.textContent!.includes(DONE), "done after the passkey");
    expect(stepUpPasskeyCalls).toBe(1);
    expect(confirmCalls).toBe(2);
  });
});

describe("the ways a request ends, and the ways the server says wait", () => {
  it("a signed-out browser goes to the ordinary sign-in with the request kept in this tab", async () => {
    // Signed out = the refresh door's coded refusal, which the real client writes before the 401
    // reaches the page (`resumeSession` → `markSessionDead`).
    const truth = await import("@ohmail/app-logic/session/session-truth");
    readAnswers = [() => { truth.markSessionDead(); return Promise.reject(refusal(401, "unauthorized")); }];
    await mount();
    await waitFor(() => replaced.length > 0, "the sign-in");
    expect(replaced).toEqual(["/login"]);
    const { takeApprovalReturn } = await import("../app/(product)/approve/approval-return.js");
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
    expect(takeApprovalReturn(), "the return is one-shot").toBeNull();
  });

  /* THE REAL CLIENT over a lapsed access and a renewal that meets a fault (a high review
     finding): the double this replaced answered a 401 the client no longer produces for a fault.
     Mutation watched red: `session_unchecked` not mapped to the reload sentence. */
  it("a renewal that met a fault keeps the browser here, and says to reload", async () => {
    realRead = true;
    const original = globalThis.fetch;
    const sent: string[] = [];
    document.cookie = "__Host-tf_csrf=stale; path=/; Secure";
    document.cookie = "__Host-tf_owner=acct-1; path=/; Secure";
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      sent.push(`${init?.method ?? "GET"} ${url}`);
      const body = url === "/auth/refresh"
        ? { status: 503, error: { code: "db_busy", message: "busy" } }
        : { status: 401, error: { code: "unauthorized", message: "authentication required" } };
      return new Response(JSON.stringify({ error: body.error }), { status: body.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const el = await mount();
      await waitFor(() => el.textContent!.includes("Reload this page to try again."), "the reload sentence", 8000);
      expect(sent, "the renewal was never asked").toContain("POST /auth/refresh");
      expect(el.textContent).not.toMatch(/sent again/);
      expect(replaced).toEqual([]);
    } finally {
      globalThis.fetch = original;
      document.cookie = "__Host-tf_owner=; max-age=0; path=/; Secure";
    }
    // The client's own renewal retries before the sentence (3.7 s on the CI VMs), under the 8 s waitFor.
  }, 15_000);

  it("a busy read is retried and the page renders; a busy confirm keeps Confirm live", async () => {
    readAnswers = [() => Promise.reject(busy()), () => Promise.resolve(facts())];
    confirmAnswers = [() => Promise.reject(busy()), () => Promise.resolve({ approved: true })];
    readAnswers.push(claimed);
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request after a busy read");
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(DONE), "done after a busy confirm");
    expect(confirmCalls).toBe(2);
  });

  it("a server busy past the ladder names the server and leaves Confirm on screen", async () => {
    confirmAnswers = [() => Promise.reject(busy())];
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes("The server is still busy. Press Confirm to try again."), "the gave-up line", 6000);
    expect(button(el, "Confirm").disabled).toBe(false);
  });

  it.each([
    ["approval_expired", 410, "This request has expired. Start again from your computer."],
    ["approval_used", 410, "This request was already used."],
    ["approval_denied", 410, "This request was declined in the browser."],
    ["not_found", 404, "There is no sign-in request here for this account."],
  ] as const)("a %s refusal at the read renders its sentence", async (code, status, sentence) => {
    readAnswers = [() => Promise.reject(refusal(status, code))];
    const el = await mount();
    await waitFor(() => el.textContent!.includes(sentence), sentence);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it.each([
    ["en", "This request has expired. Return to the app and start again."],
    ["de", "Diese Anfrage ist abgelaufen. Kehre zur App zurück und starte erneut."],
  ] as const)("a phone countdown gives app recovery in %s", async (locale, sentence) => {
    readAnswers = [() => Promise.resolve(facts({ platform: "Android", expiresIn: 0 }))];
    const el = await mount(ID, locale);
    await waitFor(() => el.textContent!.includes(sentence), sentence);
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("an already-confirmed request reads as done", async () => {
    readAnswers = [() => Promise.resolve(facts({ approved: true }))];
    readAnswers.push(claimed);
    const el = await mount();
    expect(el.textContent).not.toContain(DONE);
    expect(button(el, "Not me").disabled).toBe(false);
    await waitFor(() => el.textContent!.includes(DONE), "done");
  });

  it("no request in the URL says where the page opens from", async () => {
    const el = await mount("");
    await waitFor(() => el.textContent!.includes("This page opens from the ohmail app on your computer."), "missing");
  });
});

/*
 * THE REAL CLIENT, NO MOCK IN FRONT OF THE OWNER GATE. A browser that never signed in holds no
 * `tf_owner`, and the gate refused the page's first read before anything was sent, so the signed-out
 * branch was unreachable and the page said "Reload the page and it comes back", which was false.
 */
describe("the page settles whose browser this is before it asks for the request", () => {
  it("a browser with no marker and no session goes to /login and comes back to this request", async () => {
    realRead = true;
    wire((_m, url) => (url === "/auth/refresh" ? REFRESH_MISSING : UNAUTHORIZED));
    const el = await mount();
    await waitFor(() => replaced.length > 0, "the sign-in");
    expect(replaced).toEqual(["/login"]);
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
    expect(el.textContent).not.toMatch(LOST);
    expect(sent).toContain("GET /api/auth/session");
    expect(reads(), "the request was asked for before the page knew whose browser this is").toEqual([]);
  });

  it("an enrollment-only session is no sign-in: /login runs the second factor and comes back", async () => {
    realRead = true;
    wire((_m, url) => (url === "/api/auth/session" ? { status: 200, body: session(ACCT, "enrollment") } : UNAUTHORIZED));
    await mount();
    await waitFor(() => replaced.length > 0, "the sign-in");
    expect(replaced).toEqual(["/login"]);
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
    expect(reads()).toEqual([]);
  });

  it("a live session whose marker went missing gets it back from the session read, and the page renders", async () => {
    realRead = true;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac")
      && accountLine(el) !== "", "the request and the account line");
    expect(el.textContent).not.toMatch(LOST);
    expect(replaced).toEqual([]);
  });

  it.each([false, true])("keeps the installed authenticator choice with a step-up verdict of %s", async stepUpRequired => {
    readAnswers = [() => Promise.resolve(facts({ network: "same", codeRequired: true, stepUpRequired, totpProof: "a".repeat(32) }))];
    const el = await mount();
    await press(button(el, "Use authenticator app"));
    if (stepUpRequired) expect(codeField(el)?.labels?.[0]?.textContent).toBe(messages.stepUp.codeLabel);
    else expect(el.querySelector("input")?.getAttribute("aria-label")).toContain("authenticator app");
    expect(button(el, "Not me").disabled).toBe(false);
    expect(confirmCalls).toBe(0);
  });

  it("checks a stale session before asking for the installed authenticator proof and never replays a factor", async () => {
    readAnswers = [() => Promise.resolve(facts({
      network: "same", codeRequired: true, stepUpRequired: true, totpProof: "a".repeat(32),
    }))];
    const browserCode = "7".repeat(6);
    confirmAnswers = [() => Promise.resolve({ approved: true, browserCode })];
    const el = await mount();
    await press(button(el, "Use authenticator app"));
    expect(dialog(el)).not.toBeNull();
    const fill = (input: HTMLInputElement, digit: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, digit.repeat(6));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await fill(codeField(el)!, "3");
    await press(button(el, "Confirm"));
    expect(stepUpTotpCalls).toBe(1);
    expect(confirmCalls).toBe(0);
    expect(el.textContent).toContain(messages.approve.checkAuthenticator);
    expect(el.textContent).toContain(messages.approve.authenticatorCode.replace("{app}", "ohmail"));
    const input = el.querySelector("input")!;
    expect(input.value).toBe("");
    await fill(input, "4");
    await press(button(el, "Confirm"));
    expect(confirmCalls).toBe(1);
    expect(el.textContent).toContain(browserCode);
  });

  it("submits only the chosen authenticator proof, handles a typo and shows the return code", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    const totpProof = "a".repeat(32);
    const browserCode = "7".repeat(6);
    let attempts = 0;
    wire((method, url, body) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts({ network: "same", codeRequired: true, totpProof }) };
      if (method === "POST" && url === READ + "/confirm") {
        const data = JSON.parse(String(body));
        if (data.totpProof !== totpProof || data.deviceCode || data.bindingCode || !data.totpCode) return UNAUTHORIZED;
        attempts++;
        if (attempts === 1) return { status: 401, body: { error: { code: "credential_refused", message: "wrong" } } };
        return { status: 200, body: { approved: true, browserCode } };
      }
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.querySelector("input") !== null, "the code prompt");
    const input = el.querySelector("input")!;
    const enter = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await enter("1".repeat(6));
    await press(button(el, "Use authenticator app"));
    expect(input.value).toBe("");
    expect(input.getAttribute("aria-label")).toContain("authenticator app");
    await enter("2".repeat(6));
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes("next code"), "fresh code guidance");
    expect(attempts).toBe(1);
    await enter("3".repeat(6));
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(browserCode), "return code");
    expect(attempts).toBe(2);
    expect(sent.some(path => path.includes(totpProof) || path.includes(browserCode))).toBe(false);
  });

  it("sends the device proof in the confirm body and fetches the code after a committed retry", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    const deviceCode = "2".repeat(6);
    const browserCode = "7".repeat(6);
    let bound = false;
    wire((m, url, body) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts({
        network: "different", codeRequired: true, bindingRequired: true, browserCodeAvailable: true,
      }) };
      if (m === "POST" && url === `${READ}/confirm`) {
        const data = JSON.parse(String(body));
        bound = data.bindingCode === deviceCode && data.requestBrowserCode === true && data.deviceCode === undefined;
        return { status: 200, body: { approved: true } };
      }
      if (m === "GET" && url === `${READ}?recover=1` && bound) return { status: 200, body: facts({ approved: true, browserCode }) };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.querySelector("input") !== null, "the code prompt");
    const input = el.querySelector("input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, deviceCode); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(browserCode), "recovered browser code");
    expect(sent.every(path => !path.includes(deviceCode) && !path.includes(browserCode))).toBe(true);
  });

  // The released service returns the same verdict for both client versions.
  it.each([
    ["Android", "2.1.21"],
    ["Android", "current"],
    ["Linux", "2.1.21"],
    ["Linux", "current"],
  ])("confirms %s (%s) across networks after a rollback to 2.1.21", async (platform, version) => {
    realRead = true;
    const label = `${platform} ${version}`;
    wire((m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts({ platform, label, network: "different" }) };
      if (m === "POST" && url === `${READ}/confirm`) return { status: 200, body: { approved: true } };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes(messages.approve.otherNetwork), "the warning");
    expect(el.querySelector("input")).toBeNull();
    expect(button(el, "Confirm").disabled).toBe(false);
    await press(button(el, "Confirm"));
    expect(sent.filter((path) => path === `POST ${READ}/confirm`)).toHaveLength(1);
  });

  it("control: a signed-in browser reads the request and one press confirms it", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    wire((m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ && sent.includes(`POST ${READ}/confirm`)) {
        return { status: 410, body: { error: { code: "approval_used", message: "Used" } } };
      }
      if (url === READ) return { status: 200, body: facts() };
      if (m === "POST" && url === `${READ}/confirm`) return { status: 200, body: { approved: true } };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(DONE), "done");
    expect(sent).toContain(`POST ${READ}/confirm`);
    expect(replaced).toEqual([]);
  });

  it("a browser whose marker names ANOTHER account says so, binds nothing and asks for no request", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes(messages.session.refusedOwnerMismatch), "the mismatch sentence");
    expect(reads()).toEqual([]);
    expect(sent.filter((s) => s === "GET /api/auth/session"), "only the classifier asked who this is").toHaveLength(1);
    expect(apiOwnerBinding().kind).not.toBe("bound");
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("a sign-out this browser asked for and the server never confirmed is said, and nothing is bound", async () => {
    realRead = true;
    document.cookie = "__Host-tf_owner=signed_out_pending; path=/; Secure";
    wire((_m, url) => (url === "/api/auth/session" ? { status: 200, body: session(ACCT) } : UNAUTHORIZED));
    const el = await mount();
    await waitFor(() => el.textContent!.includes(messages.session.refusedOwnerSignedOut), "the sign-in-again sentence");
    expect(reads()).toEqual([]);
    expect(apiOwnerBinding().kind).not.toBe("bound");
  });

  it("control: a signed-in browser's expired request reads its own sentence", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 410, body: { error: { code: "approval_expired", message: "server words" } } };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("This request has expired. Start again from your computer."), "expired");
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("control: a read that meets a renewal fault says to reload, after the session read named the account", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === "/auth/refresh") return { status: 503, body: { error: { code: "db_busy", message: "busy" } } };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("Reload this page to try again."), "the reload sentence");
    expect(reads(), "one read, no busy retry: a renewal fault is not a busy server").toEqual([`GET ${READ}`]);
    expect(replaced).toEqual([]);
  });

  it("a marker that goes before the press sends the page back through the settle step, not to a dead end", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let signedIn = true;
    wire((_m, url) => {
      if (url === "/auth/refresh") return REFRESH_MISSING;
      if (url === "/api/auth/session") return signedIn ? { status: 200, body: session(ACCT) } : UNAUTHORIZED;
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac")
      && accountLine(el) !== "", "the request and the account line");
    // Another tab signed out: the server ended the session and cleared the jar, marker included.
    signedIn = false;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Confirm"));
    await waitFor(() => replaced.length > 0, "the sign-in");
    expect(replaced).toEqual(["/login"]);
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
    expect(el.textContent).not.toMatch(LOST);
    expect(sent.filter((s) => s.endsWith("/confirm")), "a confirm left with no account named").toEqual([]);
  });

  it("a tab latched dead with a live session in the jar reads the request once the settle names the account", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    // The mint is now, so the renewal the revival arms is minutes away rather than due.
    localStorage.setItem("ohmail.session.mintedAt", String(Date.now()));
    const truth = await import("@ohmail/app-logic/session/session-truth");
    truth.markSessionDead();
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac") || replaced.length > 0, "the request");
    expect(replaced, "a live session was sent to sign in again: /login forwards it straight back").toEqual([]);
    expect(el.textContent).toContain("studio-mac");
    expect(truth.sessionIsDead()).toBe(false);
  });

  it("a tab whose own sign-out was never confirmed says sign in again, and nothing is bound", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    blockApiOwner();
    wire((_m, url) => (url === "/api/auth/session" ? { status: 200, body: session(ACCT) } : UNAUTHORIZED));
    const el = await mount();
    await waitFor(() => el.textContent!.includes(messages.session.refusedOwnerSignedOut), "the sign-in-again sentence");
    expect(reads()).toEqual([]);
    expect(apiOwnerBinding().kind).toBe("blocked");
  });

  it("after the settle, an answer naming another account is refused", async () => {
    realRead = true;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts(), account: OTHER };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => reads().length > 0 && !el.textContent!.includes(messages.approve.working), "the read's answer");
    expect(el.textContent, "another account's request rendered").not.toContain("studio-mac");
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(apiOwnerBinding()).toEqual({ kind: "pending", owner: ACCT });
  });

  it("a session read that meets a busy server is asked again on the ladder, and the page renders", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let asked = 0;
    wire((_m, url) => {
      if (url === "/api/auth/session") {
        asked += 1;
        return asked === 1
          ? { status: 503, body: { error: { code: "db_busy", message: "busy", retryable: true } } }
          : { status: 200, body: session(ACCT) };
      }
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request after a busy session read");
    expect(el.textContent).not.toContain(messages.approve.signInUnchecked);
  });

  it("Not me with the marker gone goes back through the settle step too", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let signedIn = true;
    wire((_m, url) => {
      if (url === "/auth/refresh") return REFRESH_MISSING;
      if (url === "/api/auth/session") return signedIn ? { status: 200, body: session(ACCT) } : UNAUTHORIZED;
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac")
      && accountLine(el) !== "", "the request and the account line");
    signedIn = false;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Not me"));
    await waitFor(() => replaced.length > 0, "the sign-in");
    expect(replaced).toEqual(["/login"]);
    expect(takeApprovalReturn()).toBe(`/approve?request=${ID}`);
    expect(el.textContent).not.toMatch(LOST);
    expect(sent.filter((s) => s.endsWith("/deny")), "a deny left with no account named").toEqual([]);
  });

  it("a jar that became another account's before the press says so in the reader's language", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    wire((_m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount(ID, "de");
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
    // A countdown tick renders the page again: the settled binding must not follow the jar.
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    expect(apiOwnerBinding(), "a render re-pended the page to the jar's new account").toEqual({ kind: "bound", owner: ACCT });
    await press(button(el, "Bestätigen"));
    await waitFor(() => el.textContent!.includes(de.session.refusedOwnerMismatch), "the German mismatch sentence");
    expect(el.textContent).not.toContain("This window is signed in to a different account");
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(sent.filter((s) => s.endsWith("/confirm"))).toEqual([]);
  });

  /* The reviewer's PROBE A: the jar held another account's session and no marker, the press settled
     again onto that account, and the page kept naming the first one over a Confirm bound to the second. */
  it("a settle again that lands on another account never names the first account", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    let phase = 1;
    let later = 0;
    wire((_m, url) => {
      if (url === "/api/auth/session") {
        if (phase === 1) return { status: 200, body: sessionAs(ACCT, "first@example.test") };
        later += 1;
        return later === 1
          ? { status: 200, body: sessionAs(OTHER, "second@example.test") }
          : { status: 500, body: { error: { code: "internal", message: "fault" } } };
      }
      if (url === READ) return { status: 200, body: facts(), account: phase === 1 ? ACCT : OTHER };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => accountLine(el).includes("first@example.test"), "the first account line");
    phase = 2;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Confirm"));
    await waitFor(() => reads().length >= 2 && later >= 2
      && [...el.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim().startsWith("Confirm")), "the page settled again");
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(apiOwnerBinding()).toEqual({ kind: "bound", owner: OTHER });
    expect(el.textContent, "the page names the account the confirm no longer binds").not.toContain("first@example.test");
    expect(sent.filter((s) => s.endsWith("/confirm"))).toEqual([]);
  });

  it("control: after that settle the line names the second account once its own read lands", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let phase = 1;
    let later = 0;
    wire((_m, url) => {
      if (url === "/api/auth/session") {
        if (phase === 1) return { status: 200, body: sessionAs(ACCT, "first@example.test") };
        later += 1;
        return { status: 200, body: sessionAs(OTHER, "second@example.test") };
      }
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => accountLine(el).includes("first@example.test"), "the first account line");
    phase = 2;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Confirm"));
    await waitFor(() => accountLine(el).includes("second@example.test"), "the second account line");
    expect(el.textContent).not.toContain("first@example.test");
  });

  it("a settle again whose request read fails leaves no earlier request and no Confirm on screen", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let phase = 1;
    wire((_m, url) => {
      if (url === "/api/auth/session") {
        return { status: 200, body: session(ACCT) };
      }
      if (url === READ) {
        return phase === 1
          ? { status: 200, body: facts() }
          : { status: 410, body: { error: { code: "approval_expired", message: "server words" } } };
      }
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    phase = 2;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes("This request has expired. Start again from your computer."), "the expired sentence");
    expect(el.textContent).not.toContain("studio-mac");
    expect(el.querySelectorAll("button")).toHaveLength(0);
  });

  it("while the page settles again it says so and offers nothing to press", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    let phase = 1;
    const answer = held<Wire>();
    wire((_m, url) => {
      if (url === "/api/auth/session") return phase === 1 ? { status: 200, body: session(ACCT) } : answer.promise;
      if (url === READ) return { status: 200, body: facts() };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    phase = 2;
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    await press(button(el, "Confirm"));
    await waitFor(() => el.textContent!.includes(messages.approve.working), "the working line");
    expect(el.querySelectorAll("button")).toHaveLength(0);
    expect(el.textContent).not.toContain(messages.approve.expired);
    answer.release({ status: 200, body: session(ACCT) });
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request after the settle");
  });

  it("a settle the page abandoned binds nothing when its answer lands late", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    const answer = held<Wire>();
    wire((_m, url) => (url === "/api/auth/session" ? answer.promise : UNAUTHORIZED));
    await mount();
    await waitFor(() => sent.includes("GET /api/auth/session"), "the settle's read");
    const r = root!;
    await act(async () => { r.unmount(); });
    root = null;
    answer.release({ status: 200, body: session(ACCT) });
    await act(async () => { await new Promise((res) => setTimeout(res, 60)); });
    expect(apiOwnerBinding(), "a page that is gone bound the client").toEqual({ kind: "pending", owner: ACCT });
  });

  /* STEP-UP-PROMPT-SAYS-THE-RELOAD-SENTENCE: the marker goes while the inline prompt is up. The
     prompt hands the refusal to the page's settle step; it never says either reload sentence, and
     the confirm it parked does not run by itself after the page settled again. */
  it("a marker that goes under the step-up prompt's own read settles the page again, never the reload sentence", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    let stage: "page" | "prompt" | "after" = "page";
    wire((m, url) => {
      if (url === "/api/auth/session") {
        if (stage !== "prompt") return { status: 200, body: session(ACCT) };
        // The prompt's read: another tab's sign-out takes the marker under it, and nothing writes it back.
        stage = "after";
        document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
        return { status: 200, body: session(ACCT) };
      }
      if (url === READ) return { status: 200, body: facts() };
      if (m === "POST" && url === `${READ}/confirm`) {
        stage = "prompt";
        return { status: 403, body: { error: { code: "step_up_required", message: "recent 2FA re-assertion required" } } };
      }
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => stage === "after" && reads().length >= 2
      && dialog(el) === null
      && [...el.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim().startsWith("Confirm")), "the page settled again");
    expect(el.textContent).not.toMatch(LOST);
    expect(sent.filter((s) => s.endsWith("/confirm")), "the parked confirm ran by itself").toHaveLength(1);
    expect(apiOwnerBinding()).toEqual({ kind: "bound", owner: ACCT });
  });

  it("a marker that goes before the factor is verified settles the page again, and the parked confirm does not run", async () => {
    realRead = true;
    document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
    wire((m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
      if (url === READ) return { status: 200, body: facts() };
      if (m === "POST" && url === `${READ}/confirm`) {
        return { status: 403, body: { error: { code: "step_up_required", message: "recent 2FA re-assertion required" } } };
      }
      if (m === "POST" && url === "/api/auth/step-up/totp") return { status: 200, body: { ok: true } };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
    await press(button(el, "Confirm"));
    await waitFor(() => codeField(el) !== null, "the inline prompt's code field");
    document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
    const input = codeField(el)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, "123456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await waitFor(() => dialog(el) === null
      && [...el.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim().startsWith("Confirm")), "the page settled again");
    expect(el.textContent).not.toMatch(LOST);
    expect(sent, "the factor went out with no account named").not.toContain("POST /api/auth/step-up/totp");
    expect(sent.filter((s) => s.endsWith("/confirm")), "the parked confirm ran by itself").toHaveLength(1);
  });

  it("a marker that cannot be read back ends on 'could not be checked' after one more settle, never a loop", async () => {
    realRead = true;
    // Not id-shaped, so it reads as absent; each settle heals it from the session read, and this
    // browser keeps none of those writes (a shadowing cookie, a blocked write).
    document.cookie = `__Host-tf_owner=${encodeURIComponent("acct/1")}; path=/; Secure`;
    const jar = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
    const set = vi.spyOn(Document.prototype, "cookie", "set").mockImplementation(function (this: Document, v: string) {
      if (!v.startsWith("__Host-tf_owner=")) jar.set!.call(this, v);
    });
    try {
      wire((_m, url) => {
        if (url === "/api/auth/session") return { status: 200, body: session(ACCT) };
        if (url === READ) return { status: 200, body: facts() };
        return UNAUTHORIZED;
      });
      const el = await mount();
      await waitFor(() => el.textContent!.includes(messages.approve.signInUnchecked), "the could-not-be-checked sentence");
      expect(el.textContent).not.toMatch(LOST);
      expect(sent.filter((s) => s === "GET /api/auth/session")).toHaveLength(2);
      expect(set.mock.calls.filter(([v]) => String(v).startsWith(`__Host-tf_owner=${ACCT};`)), "no settle healed the jar").toHaveLength(2);
      expect(reads()).toEqual([]);
    } finally {
      set.mockRestore();
    }
  });
});

describe("the sign-in's way back is an id, never a URL", () => {
  it("keeps only a request id, once, and not past ten minutes", async () => {
    const { rememberApprovalRequest, takeApprovalReturn } = await import("../app/(product)/approve/approval-return.js");
    rememberApprovalRequest("https://elsewhere.test/");
    expect(takeApprovalReturn()).toBeNull();
    rememberApprovalRequest(ID, 1_000);
    expect(takeApprovalReturn(1_000 + 10 * 60_000 + 1)).toBeNull();
    rememberApprovalRequest(ID, 1_000);
    expect(takeApprovalReturn(2_000)).toBe(`/approve?request=${ID}`);
    sessionStorage.setItem("ohmail.approve.request", JSON.stringify({ id: `${ID}&next=x`, at: 1 }));
    expect(takeApprovalReturn(2)).toBeNull();
  });
});

/**
 * A FACTOR ALREADY ON ITS WAY when the page settles again runs nothing parked behind the prompt.
 * The prompt's own read answers owner_absent while the code is out, the page settles and the
 * prompt goes, and only then does the factor's answer land. The confirm that opened the prompt is
 * the only one sent: none may follow without a press on the settled page, whichever account it
 * now names and whether or not the factor's answer names one.
 */
const STEP_UP = "/api/auth/step-up/totp";
const STEP_UP_REQUIRED = { error: { code: "step_up_required", message: "recent 2FA re-assertion required" } };

/** One interleaving: the prompt's own read is held, the factor goes out, the read answers after the
 *  marker went (owner_absent -> the page settles again), and ONLY THEN the factor's answer lands. */
async function inflight(opts: { resettleAs: string; factorHeader: string | null }): Promise<Record<string, unknown>> {
  realRead = true;
  document.cookie = `__Host-tf_owner=${ACCT}; path=/; Secure`;
  document.cookie = "__Host-tf_csrf=c1; path=/; Secure";
  let jar = ACCT;
  let stage: "page" | "prompt" | "after" = "page";
  const promptRead = held<void>();
  const factor = held<void>();
  let confirms = 0;
  const confirmBinding: string[] = [];
  const { apiOwnerBinding: binding } = await import("../app/api-client");
  wire(async (m, url) => {
    if (url === "/api/auth/session") {
      if (stage === "prompt") {
        stage = "after";
        await promptRead.promise;
        document.cookie = "__Host-tf_owner=; path=/; Secure; max-age=0";
        jar = opts.resettleAs;
        return { status: 200, body: session(ACCT), account: ACCT };
      }
      return { status: 200, body: sessionAs(jar, `${jar}@example.test`), account: jar };
    }
    if (url === READ) return { status: 200, body: facts(), account: jar };
    if (m === "POST" && url === `${READ}/confirm`) {
      confirms += 1;
      confirmBinding.push(JSON.stringify(binding()));
      if (confirms === 1) { stage = "prompt"; return { status: 403, body: STEP_UP_REQUIRED, account: jar }; }
      return { status: 200, body: { approved: true }, account: jar };
    }
    if (m === "POST" && url === STEP_UP) {
      await factor.promise;
      return opts.factorHeader === null ? { status: 200, body: { ok: true } } : { status: 200, body: { ok: true }, account: opts.factorHeader };
    }
    return UNAUTHORIZED;
  });
  const el = await mount();
  await waitFor(() => el.textContent!.includes("studio-mac"), "the request");
  await press(button(el, "Confirm"));
  await waitFor(() => codeField(el) !== null, "the prompt's code field");
  const input = codeField(el)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, "123456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await waitFor(() => sent.includes(`POST ${STEP_UP}`), "the factor on the wire");
  promptRead.release();
  await waitFor(() => dialog(el) === null
    && [...el.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim().startsWith("Confirm"))
    && accountLine(el) !== "", "the page settled again, naming its account");
  const atResettle = { confirms, line: accountLine(el), binding: JSON.stringify(binding()) };
  factor.release();
  await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
  return {
    atResettle,
    confirmsAfterFactor: confirms,
    confirmBinding,
    done: el.textContent!.includes(DONE),
    bindingAfter: JSON.stringify(binding()),
    sentTail: sent.slice(-6),
  };
}

describe("a factor in flight when the page settles again runs no parked confirm", () => {
  it("the page settles on the same account: the first confirm is the only one", async () => {
    const r = await inflight({ resettleAs: ACCT, factorHeader: ACCT });
    expect(r.confirmsAfterFactor, JSON.stringify(r)).toBe(1);
    expect(r.done).toBe(false);
  });
  it("the page settles on another account and the factor's answer names the first", async () => {
    const r = await inflight({ resettleAs: OTHER, factorHeader: ACCT });
    expect(r.confirmsAfterFactor, JSON.stringify(r)).toBe(1);
    expect(r.done).toBe(false);
  });
  it("the factor's answer names no account: still no second confirm", async () => {
    const r = await inflight({ resettleAs: OTHER, factorHeader: null });
    expect(r.confirmsAfterFactor, JSON.stringify(r)).toBe(1);
    expect(r.done).toBe(false);
  });
  it("a return onto a binding another account left names whom it signs in, and confirms nothing", async () => {
    realRead = true;
    bindApiOwner(ACCT);
    document.cookie = `__Host-tf_owner=${OTHER}; path=/; Secure`;
    document.cookie = "__Host-tf_csrf=c2; path=/; Secure";
    wire((m, url) => {
      if (url === "/api/auth/session") return { status: 200, body: sessionAs(OTHER, "b@example.test"), account: OTHER };
      if (url === READ) return { status: 200, body: facts(), account: OTHER };
      return UNAUTHORIZED;
    });
    const el = await mount();
    await waitFor(() => el.textContent!.includes("studio-mac") && accountLine(el) !== "", "the request and its account line");
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    const r = { line: accountLine(el), binding: JSON.stringify(apiOwnerBinding()),
      confirmsSent: sent.filter((s) => s.endsWith("/confirm")).length, sent };
    expect(r.confirmsSent, JSON.stringify(r)).toBe(0);
    expect(r.line).toContain("b@example.test");
  });
});
