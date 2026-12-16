/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { TextProvider } from "@ohmail/app/text";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { within } from "@testing-library/react";

import { DesktopGate } from "../src/DesktopGate.js";
import { DEFAULT_MAIL_ASKED_KEY } from "../src/DesktopDefaultMail.js";
import { engineLogout, type EngineStatus } from "../src/bridge-fetch.js";
import { DOOR_COPY, machineWord } from "../src/door-copy.js";
import { MACHINE_WORD } from "../src/platform.js";
import { setActiveCatalog } from "../../webapp/app/shell/locale.js";
import en from "../../webapp/messages/en.json";
import de from "../../webapp/messages/de.json";
import { expectKept, expectSwept, seedWindowKeys, type WindowKeys } from "./_window-keys.js";

/**
 * A SIGN-OUT THE SERVER DID NOT CONFIRM IS SAID ONCE, WHERE THE PRESS LANDS. The window asks the
 * engine to end the session before the shell's own sign-out (whose answer the shell drops), and a
 * press whose server did not confirm leaves one line on the chooser: signed out here, maybe still
 * listed there. A refused or unanswered first step never refuses the press, and a pending switch
 * is left wholly to the shell, which refuses it. The window's own keys for the mailbox it showed
 * go with the press, confirmed or not; a press the shell refused keeps them.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

interface Host {
  __TAURI_INTERNALS__?: {
    invoke: (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
    transformCallback: (cb: (payload: unknown) => void, once?: boolean) => number;
  };
}
const host = globalThis as unknown as Host;

const MANAGED: EngineStatus = {
  state: "serving", mode: "cloud", address: "someone@ohmail.app", mailboxId: "mbx-1", credentialState: "ready",
  cloudUrl: "https://api.ohmail.app",
} as EngineStatus;
const PAIRED: EngineStatus = {
  ...MANAGED, flavor: "desktop-host", address: "someone@example.com",
  baseUrl: "http://sidecar", cloudUrl: "https://kestrel.tail1234.ts.net",
} as EngineStatus;
const LOCAL: EngineStatus = {
  state: "serving", mode: "local", address: "someone@example.com", mailboxId: "mbx-1", credentialState: "ready",
} as EngineStatus;
const SIGNED_OUT = { state: "not_configured", mode: null, missing: ["config.json"] } as unknown as EngineStatus;
const SELF_HOSTED: EngineStatus = { ...MANAGED, cloudUrl: "https://mail.example.test" };

function encode(status: number, body: string): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}
const EMPTY_PAGE = JSON.stringify({
  changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "MA", hasMore: false,
  serverTime: "2026-01-01T00:00:00.000Z",
});
const EMPTY_SNAPSHOT = JSON.stringify({ asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 500 } });

/** What the engine's `DELETE /cloud/session` answers, or `"throw"` for an engine that cannot be asked. */
type DeleteAnswer = Record<string, unknown> | "throw";

/** The shell's refusal of its own sign-out, in the `logout: "throw"` stand-in. */
const LOGOUT_REFUSED = "the shell could not remove the door";

/** The stand-in shell: a serving door that `engine_logout` turns into an install with no door. */
function fakeShell(
  start: EngineStatus, del: DeleteAnswer = { status: "signed_out", revokedAtHost: true }, logout: "throw" | null = null,
) {
  let current = start;
  const asked: string[] = [];
  host.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command, payload) => {
      const method = String(payload?.method ?? "GET");
      const url = String(payload?.url ?? "");
      asked.push(command === "engine_request" ? `${method} ${url}` : command);
      if (command === "engine_status") return current;
      if (command === "default_mail_status") return { state: "not-default" };
      if (command === "default_mail_request") return { how: "system-dialog", state: "not-default" };
      if (command === "engine_logout" && logout === "throw") throw new Error(LOGOUT_REFUSED);
      if (command === "engine_logout") { current = SIGNED_OUT; return current; }
      if (command === "engine_request") {
        if (method === "DELETE" && url === "/cloud/session") {
          if (del === "throw") throw new Error("the engine went away before it answered");
          return encode(200, JSON.stringify(del));
        }
        if (url === "/health") return encode(200, JSON.stringify({ signedIn: true, sessionExpired: false }));
        if (url === "/local/ai") return encode(404, "{}"); // no local model: the form draws nothing
        if (url.startsWith("/sync/snapshot")) return encode(200, EMPTY_SNAPSHOT);
        if (url.startsWith("/mailboxes")) return encode(200, JSON.stringify({ items: [] }));
        return encode(200, EMPTY_PAGE);
      }
      return null;
    },
  };
  return { asked, deletes: () => asked.filter((a) => a === "DELETE /cloud/session").length };
}

describe("engineLogout(press)", () => {
  afterEach(() => { delete host.__TAURI_INTERNALS__; });

  it("asks the engine to end the session BEFORE the shell's sign-out, and hears the server's answer", async () => {
    const shell = fakeShell(MANAGED, { status: "signed_out", revokedAtHost: true });
    const out = await engineLogout({ status: MANAGED, session: "live" });
    expect(shell.asked).toEqual(["DELETE /cloud/session", "engine_logout"]);
    expect(out).toEqual({ status: SIGNED_OUT, stillListedFrom: null, waiting: null });
  });

  it("a server that did not confirm keeps the press's door for the sentence", async () => {
    fakeShell(MANAGED, { status: "signed_out", revokedAtHost: false });
    expect((await engineLogout({ status: MANAGED, session: "live" })).stillListedFrom).toEqual(MANAGED);
  });

  it("nothing held is nothing to say", async () => {
    fakeShell(MANAGED, { status: "signed_out" });
    expect((await engineLogout({ status: MANAGED, session: "live" })).stillListedFrom).toBeNull();
  });

  it("an engine that cannot be asked never refuses the press: the shell still signs out, and it is said", async () => {
    const shell = fakeShell(MANAGED, "throw");
    const out = await engineLogout({ status: MANAGED, session: "live" });
    expect(shell.asked).toEqual(["DELETE /cloud/session", "engine_logout"]);
    expect(out.status).toEqual(SIGNED_OUT);
    expect(out.stillListedFrom).toEqual(MANAGED);
  });

  it.each([true, false])("an unread Cloud session still asks the server to revoke it (confirmed: %s)", async (confirmed) => {
    const shell = fakeShell(MANAGED, { status: "signed_out", revokedAtHost: confirmed });
    const out = await engineLogout({ status: MANAGED, session: "unknown" });
    expect(shell.asked).toEqual(["DELETE /cloud/session", "engine_logout"]);
    expect(out).toEqual({ status: SIGNED_OUT, stillListedFrom: confirmed ? null : MANAGED, waiting: null });
  });

  it("THE FENCE: a press over a pending switch or a pending door asks the engine nothing first", async () => {
    for (const pending of [{ switchPending: true }, { identityPending: true }]) {
      const shell = fakeShell(MANAGED);
      await engineLogout({ status: { ...MANAGED, ...pending } as EngineStatus, session: "live" });
      expect(shell.deletes(), `a DELETE crossed over ${Object.keys(pending)[0]}`).toBe(0);
      expect(shell.asked).toEqual(["engine_logout"]);
    }
  });

  it("no hosted session, a local door, or no press: the shell's sign-out alone", async () => {
    for (const press of [{ status: MANAGED, session: "out" as const }, { status: LOCAL, session: "unknown" as const }, null]) {
      const shell = fakeShell(press?.status ?? MANAGED);
      const out = await engineLogout(press);
      expect(shell.asked).toEqual(["engine_logout"]);
      expect(out.stillListedFrom).toBeNull();
    }
  });
});

describe("Settings → Desktop → Sign out, read where it lands", () => {
  let root: Root | null = null;
  let el: HTMLElement | null = null;

  beforeEach(() => {
    window.location.hash = "";
    localStorage.clear();
  });
  afterEach(async () => {
    if (root) await act(async () => { root!.unmount(); });
    el?.remove();
    root = null;
    el = null;
    delete host.__TAURI_INTERNALS__;
    window.location.hash = "";
    localStorage.clear();
    setActiveCatalog("en", null);
  });

  const text = (): string => el?.textContent ?? "";
  const buttons = (label: string): HTMLButtonElement[] =>
    [...(el?.querySelectorAll("button") ?? [])].filter((b) => (b.textContent ?? "").trim() === label) as HTMLButtonElement[];
  async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
    const t0 = Date.now();
    while (!ok()) {
      if (Date.now() - t0 > ms) throw new Error(`waited ${ms} ms for ${what}; the window read: ${text().slice(0, 300)}`);
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
  }
  async function press(label: string): Promise<void> {
    const found = buttons(label);
    if (found.length !== 1) throw new Error(`expected one button saying "${label}", found ${found.length}`);
    await act(async () => { found[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  }

  async function mountAt(locale: "en" | "de", hash: string): Promise<void> {
    if (locale === "de") setActiveCatalog("de", de as never);
    window.location.hash = hash;
    el = document.createElement("div");
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => {
      root!.render(
        <IntlProvider locale={locale} messages={(locale === "de" ? de : en) as never} timeZone="UTC">
          <TextProvider locale={locale} messages={(locale === "de" ? de : en)} timeZone="UTC">
            <ThemeProvider storageKey="ohmail.theme"><ToastHost><DesktopGate /></ToastHost></ThemeProvider>
          </TextProvider>
        </IntlProvider>,
      );
    });
  }

  /**
   * Mount the gate on Settings → Desktop, run `seed` once the shell is up, press Sign out and its
   * confirmation, and wait for the doors (or `landed`).
   */
  async function signOutFromSettings(
    locale: "en" | "de", seed?: () => void, landed = (): boolean => (el?.querySelectorAll(".door-tile").length ?? 0) > 0,
  ): Promise<void> {
    await mountAt(locale, "#/settings/desktop");
    await until("the Settings pane's Sign out", () => buttons(DOOR_COPY.signOut).length === 1);
    seed?.();
    await press(DOOR_COPY.signOut);
    await until("the confirmation", () => text().includes(DOOR_COPY.installSignOutConfirm));
    await press(DOOR_COPY.signOut);
    await until("the doors the press lands on", landed);
  }

  /** The German sentence, from the catalogue itself, with this build's machine word. */
  const german = (where: string): string => {
    const door = de.desktopDoor as unknown as Record<string, string>;
    const machine = MACHINE_WORD === "Mac" ? door.machineMac! : MACHINE_WORD === "PC" ? door.machinePc! : door.machineComputer!;
    return door.signedOutStillListed!.replace("{machine}", machine).replace("{where}", where);
  };

  it("a server that did not confirm: one line naming where the account's own list lives", { timeout: 30_000 }, async () => {
    const shell = fakeShell(MANAGED, { status: "signed_out", revokedAtHost: false });
    await signOutFromSettings("en");
    expect(shell.deletes(), "the press never asked the engine to end the session").toBe(1);
    expect(shell.asked.indexOf("DELETE /cloud/session")).toBeLessThan(shell.asked.indexOf("engine_logout"));
    const choices = within(el!).getByRole("group", { name: DOOR_COPY.chooserGroupAria });
    const line = within(choices.closest<HTMLElement>(".desktop-setup")!).getByRole("status");
    expect(line.textContent).toBe(DOOR_COPY.signedOutStillListed(machineWord(), "ohmail.app"));
    expect(text()).not.toContain("api.ohmail.app");
  });

  it("the same line in German, from the German catalogue", { timeout: 30_000 }, async () => {
    fakeShell(MANAGED, { status: "signed_out", revokedAtHost: false });
    await signOutFromSettings("de");
    expect(text()).toContain(german("ohmail.app"));
    expect(text()).not.toContain("signedOutStillListed");
  });

  it("a paired door names the other computer", { timeout: 30_000 }, async () => {
    fakeShell(PAIRED, { status: "signed_out", revokedAtHost: false });
    await signOutFromSettings("en");
    expect(text()).toContain(DOOR_COPY.signedOutStillListed(machineWord(), "kestrel"));
  });

  it("the sign-out takes the recorded Sent folders the window kept for its mailbox", { timeout: 30_000 }, async () => {
    fakeShell(MANAGED, { status: "signed_out", revokedAtHost: true });
    const kept = "ohmail.window.sent-folders.mbx-1";
    localStorage.setItem(kept, JSON.stringify([["mbx-1", "Envoyés"]]));
    await signOutFromSettings("en");
    expect(localStorage.getItem(kept)).toBeNull();
  });

  it("a server that ended the session: the chooser says nothing", { timeout: 30_000 }, async () => {
    const shell = fakeShell(MANAGED, { status: "signed_out", revokedAtHost: true });
    await signOutFromSettings("en");
    expect(shell.deletes()).toBe(1);
    expect(el!.querySelector("[role=status]")?.textContent ?? "").not.toContain("Settings → Devices");
    expect(text()).not.toContain(DOOR_COPY.signedOutStillListed(machineWord(), "ohmail.app"));
  });

  it("opens the install from the Settings menu and changes the default mail app from there", async () => {
    const shell = fakeShell(MANAGED);
    localStorage.setItem(DEFAULT_MAIL_ASKED_KEY, "1");
    await mountAt("en", "#/settings");
    const install = () => {
      if (!el) return null;
      const menu = within(el).queryByRole("navigation", { name: en.settings.navAria });
      return menu && within(menu).queryByRole("button", { name: en.desktopDoor.paneLabel });
    };
    await until("the Desktop settings entry", () => install() != null);
    await act(async () => { install()!.click(); });
    await until("the default mail action", () => buttons(DOOR_COPY.mailtoMakeDefault).length === 1);
    expect(window.location.hash).toBe("#/settings/desktop");
    await press(DOOR_COPY.mailtoMakeDefault);
    expect(shell.asked.filter((command) => command === "default_mail_request")).toHaveLength(1);
    expect(shell.asked).not.toContain("engine_logout");
  });

  /* THE WINDOW FORGETS THE MAILBOX IT SHOWED, on every door, whether or not the server confirmed. */
  for (const [name, door, del] of [
    ["managed", MANAGED, { status: "signed_out", revokedAtHost: true }],
    ["managed, the server not confirming", MANAGED, { status: "signed_out", revokedAtHost: false }],
    ["self-hosted", SELF_HOSTED, { status: "signed_out", revokedAtHost: true }],
    ["paired", PAIRED, { status: "signed_out", revokedAtHost: true }],
    ["local", LOCAL, { status: "signed_out" }],
  ] as const) {
    it(`${name}: the window's keys for that mailbox go with the sign-out; another's and the preferences stay`, { timeout: 30_000 }, async () => {
      fakeShell(door, del);
      let keys: WindowKeys = { gone: [], kept: [] };
      await signOutFromSettings("en", () => { keys = seedWindowKeys(); });
      expectSwept(keys, name);
    });
  }

  it("control: a sign-out the shell refused keeps them", { timeout: 30_000 }, async () => {
    fakeShell(MANAGED, { status: "signed_out", revokedAtHost: true }, "throw");
    let keys: WindowKeys = { gone: [], kept: [] };
    await signOutFromSettings("en", () => { keys = seedWindowKeys(); }, () => text().includes(DOOR_COPY.installSignOutFailed));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expectKept(keys, "refused");
    expect(text()).not.toContain(LOGOUT_REFUSED);
  });
});
