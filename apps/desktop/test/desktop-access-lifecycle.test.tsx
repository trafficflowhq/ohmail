/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import type { EngineStatus } from "../src/bridge-fetch.js";

import en from "../../webapp/messages/en.json";
import de from "../../webapp/messages/de.json";
/* One declaration from the session's door: the links' two functions, and the access window's reading of a lift. */
import { enableExternalLinks, interceptLinkClicks, liftedAt } from "@ohmail/app-logic/session";
/* The lock as this file's own module graph builds it (the ordinary app), for the case that reads the lift it
   records: the other cases build theirs anew per distribution. */
import { DesktopAccessLock as LockAsLoaded } from "../src/DesktopAccessLock.js";

/**
 * ═══ THE WINDOW'S LOCK, IN ITS TWO DISTRIBUTIONS ═══ out of the shared `accessLock` catalogue, so
 * a date never differs from the browser tab's. The DIRECT-DOWNLOAD face has one button, whose press
 * mints the service's page and draws it as a focused link; the person's click on that link is what
 * hands it to the browser (the shell opens a link only on the person's own click) — no billing
 * logic here, one route and one anchor. The STORE face has none (App Review 3.1.1): a sentence
 * says where to go instead, and every other sentence and the sign-out stay. The distribution is a
 * BUILD-TIME literal, so each face is driven by setting it and re-importing the module graph,
 * never by a runtime switch.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

(window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia ??= ((query: string) =>
  ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false; },
  })) as never;

const LOCK = en.accessLock as unknown as Record<string, string>;
const LOCK_DE = de.accessLock as unknown as Record<string, string>;
const MANAGE_URL = "https://account.example/manage?t=abc";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  delete (globalThis as { __OHMAIL_DISTRIBUTION__?: string }).__OHMAIL_DISTRIBUTION__;
  vi.resetModules();
});

/** Build the window's lock for one distribution, and paint it with the given facts. */
async function paint(
  distribution: "direct" | "mas",
  facts: unknown,
  locale: "en" | "de" = "en",
  timeZone?: string,
): Promise<void> {
  // The literal the bundler would have folded in, set BEFORE the module graph is built: the
  // constant is read once at import, which is exactly the property under test.
  vi.resetModules();
  (globalThis as { __OHMAIL_DISTRIBUTION__?: string }).__OHMAIL_DISTRIBUTION__ = distribution;
  const { DesktopAccessLock } = await import("../src/DesktopAccessLock.js");
  await act(async () => {
    root.render(h(NextIntlClientProvider, {
      locale,
      timeZone,
      messages: locale === "en" ? en : de,
      children: h(ThemeProvider, {
        children: h(DesktopAccessLock, { facts: facts as never, scope: null, onSignedOut: () => {} }),
      }),
    }));
  });
}

const text = (): string => host.textContent ?? "";
const links = (): HTMLAnchorElement[] => [...host.querySelectorAll("a")];
const buttons = (): HTMLButtonElement[] => [...host.querySelectorAll("button")];
const primary = (): HTMLButtonElement | undefined => buttons().find((b) => b.dataset.kind === "ink");

/** The window's bridge, answering the mint; every request it carried is recorded. */
type Carried = { method: string; url: string; body: string };
function fakeBridge(mint: () => { status: number; body: string }): Carried[] {
  const carried: Carried[] = [];
  const encode = (status: number, body: string): Uint8Array => {
    const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
    const payload = new TextEncoder().encode(body);
    const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
    new DataView(out.buffer).setUint32(0, meta.byteLength, false);
    out.set(meta, 4);
    out.set(payload, 4 + meta.byteLength);
    return out;
  };
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command: string, payload?: { method?: string; url?: string; body?: number[] }) => {
      if (command !== "engine_request") return null;
      carried.push({
        method: String(payload?.method), url: String(payload?.url),
        body: new TextDecoder().decode(new Uint8Array(payload?.body ?? [])),
      });
      const m = mint();
      return encode(m.status, m.body);
    },
  };
  return carried;
}

const CLOSED = {
  reason: "payment_required" as const,
  manageUrl: MANAGE_URL,
  lifecycle: {
    state: "closed" as const,
    closedReason: "canceled" as const,
    closedAt: "2026-08-24T09:00:00.000Z",
    erasureAt: "2026-11-22T09:00:00.000Z",
  },
};

describe("the distribution decides the button, and nothing else", () => {
  it("the flag defaults to the ordinary app where no bundler ran", async () => {
    const { DISTRIBUTION, linksOutToBilling } = await import("../src/distribution.js");
    expect(DISTRIBUTION).toBe("direct");
    expect(linksOutToBilling()).toBe(true);
    // An unknown word is the ordinary app too: a typo must not silently withhold a surface.
    expect(linksOutToBilling("nonsense" as never)).toBe(true);
    expect(linksOutToBilling("mas")).toBe(false);
  });

  it("carries the formatter’s time zone on the minted billing link", async () => {
    fakeBridge(() => ({ status: 200, body: JSON.stringify({ url: MANAGE_URL }) }));
    await paint("direct", CLOSED, "en", "Europe/Zurich");
    await act(async () => { primary()!.click(); });
    expect(links().map((link) => link.href)).toEqual([`${MANAGE_URL}&timeZone=Europe%2FZurich`]);
  });

  it("DIRECT: one button; its press mints the page and draws THAT as a focused link, which only a click opens", async () => {
    const FRESH = "https://plane.ohmail.app/manage?token=FRESH";
    const carried = fakeBridge(() => ({ status: 200, body: JSON.stringify({ url: FRESH }) }));
    // A link clicked FOR the person, by script, is what the shell refuses: none may happen here.
    const scripted: string[] = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      scripted.push(this.href);
    };
    const opened: unknown[][] = [];
    vi.spyOn(window, "open").mockImplementation((...args: unknown[]) => {
      opened.push(args);
      return null;
    });
    enableExternalLinks();
    const offInterceptor = interceptLinkClicks(document, { trustSameOrigin: true });
    try {
      await paint("direct", CLOSED);
      expect(links()).toHaveLength(0);
      expect(host.innerHTML).not.toContain(MANAGE_URL);
      expect(primary()?.textContent).toBe(LOCK.subscribe);
      await act(async () => { primary()!.click(); });
      for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
      expect(carried).toEqual([{ method: "POST", url: "/account/manage-link", body: JSON.stringify({ lang: "en" }) }]);
      // `_blank` with `noopener`, focused so Enter opens it too, and nothing opened by the press.
      expect(links().map((a) => ({ href: a.href, target: a.target, rel: a.rel, text: a.textContent })))
        .toEqual([{ href: FRESH, target: "_blank", rel: "noopener noreferrer", text: LOCK.openPage }]);
      expect(document.activeElement, "the minted link does not have the focus").toBe(links()[0]);
      expect(scripted, "the press clicked the link for the person").toEqual([]);
      expect(opened, "the press opened the page with no click of the person's").toEqual([]);
      // The person's click is the open: the browser they are already signed in to, which is the
      // whole of this app's billing behaviour.
      await act(async () => {
        links()[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      });
      expect(opened).toEqual([[FRESH, "_blank", "noopener,noreferrer"]]);
      expect(text()).not.toContain(LOCK.openInBrowser);
    } finally {
      offInterceptor();
      HTMLAnchorElement.prototype.click = realClick;
      vi.restoreAllMocks();
      delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });

  it("DIRECT: a refused mint says so, and an unconfirmed address is told by name", async () => {
    let answer = { status: 503, body: JSON.stringify({ error: { code: "db_busy" } }) };
    fakeBridge(() => answer);
    try {
      await paint("direct", CLOSED);
      await act(async () => { primary()!.click(); });
      for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
      expect(host.querySelector("[role=alert]")?.textContent).toBe(LOCK.mintFailed);
      answer = { status: 403, body: JSON.stringify({ error: { code: "email_unverified" } }) };
      await act(async () => { primary()!.click(); });
      for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
      expect(host.querySelector("[role=alert]")?.textContent).toBe(LOCK.mintUnverified);
    } finally {
      delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });

  it("STORE: no link at all, and a sentence saying where to go instead", async () => {
    await paint("mas", CLOSED);
    expect(links()).toHaveLength(0);
    expect(text()).not.toContain(MANAGE_URL);
    expect(text()).toContain(LOCK.openInBrowser);
    // Every other sentence survives, and so does the one door that must never close.
    expect(text()).toContain(LOCK.mailboxUntouched);
    expect(buttons().map((b) => b.textContent)).toEqual([LOCK.signOut]);
  });

  it("STORE with no page to link to says nothing extra — there was never a button", async () => {
    await paint("mas", { ...CLOSED, manageUrl: undefined });
    expect(links()).toHaveLength(0);
    // The "open it in a browser" sentence replaces a BUTTON. With no page on offer there is
    // nothing to replace, and inventing an address here would be this app holding one.
    expect(text()).not.toContain(LOCK.openInBrowser);
    expect(text()).toContain(LOCK.mailboxUntouched);
  });

  it("THE STORE FACE'S OWN SENTENCE ASKS NOBODY TO SUBSCRIBE", () => {
    /* A store copy may not carry a call to action towards a purchase page (App Review 3.1.1),
       and "open the site to subscribe again" is one. The phone's deck already keeps this rule
       (its account-wall suite has the same arm); the desktop's store face reads THESE keys, so
       the shared catalogue keeps it too. The DIRECT face's button vocabulary is not bound. */
    const purchase = /\b(subscribe|subscription|abo|abos|abonnement\w*)\b/i;
    for (const [name, sentence] of [["en", LOCK.openInBrowser], ["de", LOCK_DE.openInBrowser]] as const) {
      expect(sentence, `the ${name} store sentence sends somebody to buy`).not.toMatch(purchase);
      expect(sentence, `the ${name} store sentence names no site`).toContain("ohmail.app");
    }
  });
});

describe("the window says what the browser tab says", () => {
  it("names the closure with its date, and when the rest goes", async () => {
    await paint("direct", CLOSED);
    expect(host.querySelector("h1")?.textContent).toMatch(/Your subscription ended on/);
    expect(text()).toContain("Aug");
    expect(text()).toMatch(/are erased on/);
    expect(text()).toContain("Nov");
  });

  it("a suspension has no erasure clock, and says who to ask", async () => {
    await paint("direct", {
      reason: "suspended" as const,
      manageUrl: MANAGE_URL,
      lifecycle: {
        state: "closed" as const, closedReason: "suspended" as const,
        closedAt: "2026-08-24T09:00:00.000Z", erasureAt: null,
      },
    });
    expect(host.querySelector("h1")?.textContent).toBe(LOCK.suspendedTitle);
    expect(text()).toContain(LOCK.erasureHeld);
    expect(text()).not.toMatch(/are erased on/);
  });

  it("ERASED shows no date — nobody can sign in to read one", async () => {
    await paint("direct", {
      reason: "payment_required" as const,
      manageUrl: MANAGE_URL,
      lifecycle: {
        state: "erased" as const, closedReason: "canceled" as const,
        closedAt: "2026-08-24T09:00:00.000Z", erasureAt: null,
      },
    });
    expect(host.querySelector("h1")?.textContent).toBe(LOCK.title);
    expect(text()).not.toMatch(/erased on/i);
  });

  it("AN OLDER SERVER STILL LOCKS, with the sentence this window has always shown", async () => {
    await paint("direct", { reason: "payment_required" as const, manageUrl: MANAGE_URL });
    expect(host.querySelector("h1")?.textContent).toBe(LOCK.title);
    expect(text()).toContain(LOCK.kept);
    // …and the old label, because there is no lifecycle to call it anything else.
    expect(primary()?.textContent).toBe(LOCK.manage);
  });

  it("is the catalogue's screen in German too — nothing here is written in English by hand", async () => {
    await paint("direct", CLOSED, "de");
    expect(text()).toContain(LOCK_DE.mailboxUntouched);
    expect(primary()?.textContent).toBe(LOCK_DE.subscribe);
    expect(text()).not.toContain("accessLock.");
  });

  it("the way back says what it does: Subscribe and the line that says what the press opens; a hold is not undone by paying", async () => {
    const day = (month: number, date: number): string => new Date(Date.UTC(2026, month - 1, date, 9)).toISOString();
    const TRIAL_ENDED = {
      reason: "payment_required" as const, manageUrl: MANAGE_URL,
      lifecycle: {
        state: "closed" as const, closedReason: "trial_ended" as const,
        closedAt: day(8, 24), erasureAt: day(9, 23),
      },
    };
    await paint("direct", TRIAL_ENDED);
    expect(primary()?.textContent).toBe("Subscribe");
    expect(text()).toContain("Opens your account page: choose a plan, pay, come back here.");
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await paint("direct", TRIAL_ENDED, "de");
    expect(primary()?.textContent).toBe("Abo abschließen");
    expect(text()).toContain("Öffnet deine Account-Seite: Tarif wählen, bezahlen, zurück hierher.");
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await paint("direct", {
      reason: "suspended" as const, manageUrl: MANAGE_URL,
      lifecycle: { state: "closed" as const, closedReason: "suspended" as const, closedAt: day(8, 24), erasureAt: null },
    }, "de");
    expect(primary()?.textContent).toBe("Deinen ohmail-Account öffnen");
    expect(text()).not.toContain(LOCK_DE.subscribeHint);
    // An account that never started its trial is offered the trial, in the browser tab's words, not a purchase.
    const NEVER_STARTED = {
      reason: "payment_required" as const, manageUrl: MANAGE_URL,
      lifecycle: { state: "closed" as const, closedReason: null, closedAt: null, erasureAt: null, formerlyPaid: false },
    };
    for (const [locale, start, hint] of [
      ["en", "Start your trial", "Opens your account page: choose a plan, start the trial, come back here."],
      ["de", "Testphase starten", "Öffnet deine Account-Seite: Tarif wählen, Testphase starten, zurück hierher."],
    ] as const) {
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      await paint("direct", NEVER_STARTED, locale);
      expect(primary()?.textContent).toBe(start);
      expect(text()).toContain(hint);
      expect(text()).not.toContain((locale === "en" ? LOCK : LOCK_DE).subscribeHint);
    }
    // Money once landed: a closure with no reason and no date is then no trial to start.
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await paint("direct", { ...NEVER_STARTED, lifecycle: { ...NEVER_STARTED.lifecycle, formerlyPaid: true } });
    expect(primary()?.textContent).toBe("Subscribe");
    // The store copy keeps its one sentence, and gains neither the button nor the line about paying.
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await paint("mas", TRIAL_ENDED);
    expect(primary()).toBeUndefined();
    expect(text()).not.toContain(LOCK.subscribeHint);
  });
});

describe("the wire the window narrows", () => {
  it("drops a state it does not know rather than rendering one", async () => {
    const { lifecycleOf } = await import("../src/bridge-fetch.js");
    expect(lifecycleOf({ state: "hibernating" })).toBeUndefined();
    expect(lifecycleOf(undefined)).toBeUndefined();
    expect(lifecycleOf({ state: "closed", closedReason: "audited" })?.closedReason).toBeNull();
    expect(lifecycleOf({ state: "closed", closedAt: "2026-08-24T09:00:00.000Z" })?.closedAt)
      .toBe("2026-08-24T09:00:00.000Z");
  });

  it("says the same six states the browser client says — two copies, one list", async () => {
    /* The window cannot import the browser's client (this build aliases it away), so the type is
       mirrored. The two lists are compared here because a drift between them is a screen on one
       surface and a fallback on the other for the same account. */
    const desktop = await import("../src/bridge-fetch.js");
    const web = await import("../../webapp/app/api-client.js");
    for (const state of ["trialing", "grace", "past_due", "active", "closed", "erased"]) {
      expect(desktop.lifecycleOf({ state })?.state, state).toBe(state);
      expect(web.lifecycleOf({ state })?.state, state).toBe(state);
    }
    expect(desktop.lifecycleOf({ state: "paused" })).toBeUndefined();
    expect(web.lifecycleOf({ state: "paused" })).toBeUndefined();
  });
});

/**
 * THE WINDOW LIFTS ON THE ACCOUNT'S FRESH WORD, AND PAINTS NO MAIL BEFORE IT, on the Cloud door.
 * The lock reads `/account/access` through the bridge on window focus and comes down on
 * `access: "open"` alone; the first paint of a mailbox with no stored `open` waits for the read.
 */
describe("the window's lift and first paint", () => {
  const OPEN = { metered: true, access: "open", canAddMailbox: true, mailboxes: 5, aiEnabled: true };
  const REFUSED = { metered: true, access: "refused", canAddMailbox: false, mailboxes: 0, aiEnabled: false };
  let accessBody: unknown = REFUSED;
  let accessStatus = 200;
  let accessReads = 0;
  let engineStatus: EngineStatus | null;
  const delivered: EngineStatus["state"][] = [];
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve(); });
  };
  beforeEach(() => {
    accessBody = REFUSED;
    accessStatus = 200;
    accessReads = 0;
    engineStatus = null;
    delivered.length = 0;
    localStorage.clear();
    sessionStorage.clear();
    const encode = (status: number, body: string): Uint8Array => {
      const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
      const payload = new TextEncoder().encode(body);
      const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
      new DataView(out.buffer).setUint32(0, meta.byteLength, false);
      out.set(meta, 4);
      out.set(payload, 4 + meta.byteLength);
      return out;
    };
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command: string, payload?: { url?: string }) => {
        if (command === "engine_status" && engineStatus !== null) {
          delivered.push(engineStatus.state);
          return engineStatus;
        }
        if (command !== "engine_request") return null;
        if (payload?.url === "/health") return encode(200, JSON.stringify({ signedIn: true }));
        if (payload?.url === "/account/access") {
          accessReads += 1;
          if (accessBody === null) return new Promise<Uint8Array>(() => {});
          return encode(accessStatus, JSON.stringify(accessBody));
        }
        if (payload?.url?.startsWith("/sync")) return encode(200, JSON.stringify({
          changes: { creates: [], updates: [], moves: [], deletes: [] },
          cursor: "1", hasMore: false, serverTime: "2026-01-01T00:00:00.000Z",
        }));
        return encode(200, "{}");
      },
    };
  });
  afterEach(() => {
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.useRealTimers();
  });

  async function lock(onLifted: () => void): Promise<void> {
    vi.resetModules();
    (globalThis as { __OHMAIL_DISTRIBUTION__?: string }).__OHMAIL_DISTRIBUTION__ = "direct";
    const { DesktopAccessLock } = await import("../src/DesktopAccessLock.js");
    await act(async () => {
      root.render(h(NextIntlClientProvider, {
        locale: "en", messages: en,
        children: h(ThemeProvider, {
          children: h(DesktopAccessLock, { facts: CLOSED as never, scope: null, onSignedOut: () => {}, onLifted }),
        }),
      }));
    });
  }

  it("keeps the account facts above the visible checking indicator and leaves sign-out available", async () => {
    vi.useFakeTimers();
    const { rememberHandoff } = await import("@ohmail/app-logic/doors/wall-lift");
    rememberHandoff(null);
    await lock(() => {});
    const status = host.querySelector('[role="status"][aria-busy="true"]');
    expect(status?.textContent).toBe(LOCK.checking);
    expect(status?.querySelector(".oh-activity-line")).not.toBeNull();
    expect(text().indexOf(LOCK.mailboxUntouched!)).toBeLessThan(text().indexOf(LOCK.checking!));
    expect(buttons().some((b) => b.textContent === LOCK.signOut && !b.disabled)).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.querySelector("[aria-busy=true]")).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(LOCK.pending);
    expect(text().indexOf(LOCK.mailboxUntouched!)).toBeLessThan(text().indexOf(LOCK.pending!));
    expect(buttons().some((b) => b.textContent === LOCK.checkAgain && !b.disabled)).toBe(true);

  });

  it("a focus read answering open lifts the lock; refused and an older API's silence do not", async () => {
    // The return debounce reads the clock, so only `Date` is faked: past it by moving the clock,
    // never by sleeping 1.6 s; every timer the lock arms stays real.
    vi.useFakeTimers({ toFake: ["Date"] });
    let lifted = 0;
    await lock(() => { lifted += 1; });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(accessReads).toBe(1);
    expect(lifted).toBe(0);
    accessBody = { metered: true, canAddMailbox: true, mailboxes: 5 };
    vi.advanceTimersByTime(1_600);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(lifted).toBe(0);
    accessBody = OPEN;
    vi.advanceTimersByTime(1_600);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(accessReads).toBe(3);
    expect(lifted).toBe(1);
  });

  it("the lift is recorded for the mounted mailbox the gate handed in, and for no other owner", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    accessBody = OPEN;
    let lifted = 0;
    // The gate names the mailbox; this window's storage owner names nobody here, so the two differ.
    await act(async () => {
      root.render(h(NextIntlClientProvider, {
        locale: "en", messages: en,
        children: h(ThemeProvider, {
          children: h(LockAsLoaded, {
            facts: CLOSED as never, scope: "mbx_walled", onSignedOut: () => {}, onLifted: () => { lifted += 1; },
          }),
        }),
      }));
    });
    expect(liftedAt("mbx_walled")).toBeNull();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(lifted).toBe(1);
    expect(liftedAt("mbx_walled"), "the lift was not recorded for the mailbox the gate named").toBe(Date.now());
    expect(liftedAt(null), "the lift was recorded for the window's storage owner").toBeNull();
    expect(liftedAt("mbx_other")).toBeNull();
  });

  it("the first paint waits for a mailbox with no stored open, and a refused answer is the lock's facts", async () => {
    const { useDesktopFirstPaint } = await import("../src/desktop-first-paint.js");
    const seen: string[] = [];
    let refusedWith: unknown = null;
    function Probe({ k }: { k: string | null }): React.ReactElement {
      seen.push(useDesktopFirstPaint(k, (f) => { refusedWith = f; }));
      return h("i", null, "x");
    }
    await act(async () => { root.render(h(Probe, { k: "mbx_1" })); });
    expect(seen[0]).toBe("asking");
    await settle();
    expect(seen[seen.length - 1]).toBe("open");
    expect(refusedWith).toMatchObject({ reason: "payment_required" });
    // A stored `open` paints at once and asks nothing.
    localStorage.setItem("ohmail.access.mbx_2", "open");
    seen.length = 0;
    const before = accessReads;
    await act(async () => { root.render(h(Probe, { k: "mbx_2" })); });
    expect(seen[0]).toBe("open");
    expect(accessReads).toBe(before);
    // No hosted account behind the mailbox: nothing to ask.
    seen.length = 0;
    await act(async () => { root.render(h(Probe, { k: null })); });
    expect(seen[0]).toBe("open");
  });

  describe("an engine restart", () => {
    const loadRestartGate = () => Promise.all([
      import("../src/DesktopGate.js"),
      import("@ohmail/app/text"),
      import("../src/bridge-fetch.js"),
      import("@ohmail/app-logic/doors/wall-lift"),
    ]);
    let restart: Awaited<ReturnType<typeof loadRestartGate>>;
    // Transform the cold Desktop bundle before the timed restart case begins.
    beforeEach(async () => { restart = await loadRestartGate(); }, 90_000);

    it("keeps a refused account locked across an engine restart while access is unanswered", async () => {
      const [{ DesktopGate, LIFECYCLE_POLL_MS }, { TextProvider }, { bridgeFetch }, { FIRST_PAINT_VERDICT_MS }] = restart;
      vi.useFakeTimers();
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      const serving: EngineStatus = { state: "serving", mode: "cloud", mailboxId: "mbx-restart", credentialState: "ready" };
      engineStatus = serving;
      accessBody = { metered: true };
      await act(async () => {
        root.render(h(NextIntlClientProvider, {
          locale: "en", messages: en, timeZone: "UTC",
          children: h(TextProvider, {
            locale: "en", messages: en, timeZone: "UTC",
            children: h(ThemeProvider, { children: h(ToastHost, null, h(DesktopGate, null)) }),
          }),
        }));
      });
      await advance(1_000);
      expect(accessReads, "the account door did not open").toBeGreaterThan(0);
      accessStatus = 402;
      accessBody = { error: { code: "subscription_required", details: { reason: "suspended" } } };
      await act(async () => { expect((await bridgeFetch("/account/access")).status).toBe(402); });
      expect(host.querySelector("main.oh-page h1")?.textContent).toBe(LOCK.suspendedTitle);

      accessBody = null;
      const readsBeforeRestart = accessReads;
      engineStatus = { ...serving, state: "restarting" };
      await advance(LIFECYCLE_POLL_MS);
      expect(delivered.at(-1)).toBe("restarting");
      engineStatus = serving;
      await advance(1_000);
      expect(delivered.at(-1)).toBe("serving");
      await advance(FIRST_PAINT_VERDICT_MS + 1);

      expect(accessReads, "the new engine did not ask for access").toBeGreaterThan(readsBeforeRestart);
      expect(host.querySelector("main.oh-page h1")?.textContent).toBe(LOCK.suspendedTitle);
      expect(host.querySelector(".fr-frame")).toBeNull();
    });
  });

  it("before a mailbox is named the account is asked at once and on the clock: refused is the lock's facts, offline is unreachable", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { useDesktopUnnamedWall, UNNAMED_ACCESS_MS } = await import("../src/desktop-first-paint.js");
    const seen: string[] = [];
    const refused: unknown[] = [];
    function Probe({ asking }: { asking: boolean }): React.ReactElement {
      seen.push(useDesktopUnnamedWall(asking, (f) => { refused.push(f); }));
      return h("i", null, "x");
    }
    const tick = async (): Promise<void> => { await act(async () => { vi.advanceTimersByTime(UNNAMED_ACCESS_MS); }); await settle(); };
    // A mailbox is shown, or no account door: nothing is asked.
    await act(async () => { root.render(h(Probe, { asking: false })); });
    await tick();
    expect(accessReads).toBe(0);
    // Open: asked at once, nothing raised.
    accessBody = OPEN;
    await act(async () => { root.render(h(Probe, { asking: true })); });
    await settle();
    expect([accessReads, refused]).toEqual([1, []]);
    // The engine answers offline: its server is not answering.
    accessStatus = 503;
    accessBody = { error: { code: "offline_read_only", message: "offline" } };
    await tick();
    expect(seen[seen.length - 1]).toBe("unreachable");
    // Refused on the clock: the lock's facts, and no longer unreachable.
    accessStatus = 200;
    accessBody = REFUSED;
    await tick();
    expect(accessReads).toBe(3);
    expect(refused).toMatchObject([{ reason: "payment_required" }]);
    expect(seen[seen.length - 1]).toBe("asking");
    // A mailbox named, or the lock up: the clock stops.
    await act(async () => { root.render(h(Probe, { asking: false })); });
    await tick();
    await tick();
    expect(accessReads).toBe(3);
  });
});

/* THE LOCK SCREEN'S SIGN-OUT SAYS A REFUSAL (ACCESS-LOCK-REFUSED-SIGN-OUT-IS-SILENT, the window's
   half): the shell refusing gave the button back and changed nothing on the screen. The sentence
   is the window's own (`door-copy.ts`), with the shell's reason in it. Mutation watched red: the
   catch's sentence dropped. */
describe("a refused sign-out on the lock screen", () => {
  it("says so under the button, with the shell's reason, and the button presses again", async () => {
    fakeBridge(() => ({ status: 200, body: "{}" }));
    const internals = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const inner = internals.invoke;
    internals.invoke = async (command, payload) => {
      if (command === "engine_logout") throw "the shell could not sign out";
      return inner(command, payload as never);
    };
    await paint("direct", CLOSED);
    const out = buttons().find((b) => b.textContent === LOCK.signOut)!;
    await act(async () => { out.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const { DOOR_COPY } = await import("../src/door-copy.js");
    const alerts = [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
    expect(alerts, "the refused sign-out was silent").toEqual([
      DOOR_COPY.accessLockSignOutRefused("the shell could not sign out"),
    ]);
    expect(buttons().find((b) => b.textContent === LOCK.signOut)!.disabled).toBe(false);
  });
});
