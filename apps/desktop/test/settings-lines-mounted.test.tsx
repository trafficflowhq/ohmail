/** @vitest-environment jsdom */
/**
 * THE DESKTOP'S SETTINGS LIST, EVERY ENTRY WITH ITS LINE: on the window signed in to ohmail Cloud and on the window
 * that reads a mailbox on this computer, each entry is its name over one line. The Cloud window says the plan's
 * standing from the access answer it already holds, and the account it is signed in to.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { OhmailEngine } from "@ohmail/client-engine";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { en } from "../../../test/support/web-catalogues.js";
import { act, installConfirmEnv, ISO, teardownConfirmEnv, tick } from "../../../test/support/web-mail-fixtures.js";
import { ROSTER, storeWith } from "../../../test/support/web-mail-fixtures.js";
import { DesktopFrame, type DesktopFrameProps } from "../src/DesktopFrame";
import { DesktopLocale } from "../src/DesktopLocale";
import { linkSlot } from "../src/link-in";

vi.mock("../src/local-mailbox-facts", async () => {
  const actual = await vi.importActual<typeof import("../src/local-mailbox-facts")>("../src/local-mailbox-facts");
  return { ...actual, readMailboxFacts: async () => ROSTER };
});

const noChange = () => undefined;
/** Room for the mount's own wait above the suite's default test timeout. */
const SLOW = 60_000;

beforeEach(() => {
  installConfirmEnv();
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  await teardownConfirmEnv();
});

async function mount(over: Partial<DesktopFrameProps>, devices?: readonly object[]) {
  vi.stubGlobal("__TAURI_INTERNALS__", {
    transformCallback: () => 1,
    invoke: async (_command: string, sent?: unknown) => {
      const encoder = new TextEncoder();
      const asked = sent instanceof Uint8Array ? new TextDecoder().decode(sent) : JSON.stringify(sent ?? null);
      const found = devices !== undefined && asked.includes("/devices");
      const header = encoder.encode(JSON.stringify({ status: found ? 200 : 404, statusText: "", h: [["content-type", "application/json"]] }));
      const body = encoder.encode(JSON.stringify(found ? { items: devices } : {}));
      const bytes = new Uint8Array(4 + header.length + body.length);
      new DataView(bytes.buffer).setUint32(0, header.length, false);
      bytes.set(header, 4);
      bytes.set(body, 4 + header.length);
      return bytes;
    },
  });
  window.location.hash = "#/settings";
  const engine = new OhmailEngine({
    store: await storeWith([], []),
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "1",
        hasMore: false,
        serverTime: ISO,
      }),
      fetchBody: async () => ({
        text: "",
        html: null,
        loadedRemoteContent: false,
        unsubscribe: "no_header",
        unsubscribeUrl: null,
      }),
      mutate: async () => ({ changes: [], seq: null }),
      withdrawSend: async () => ({ outcome: "unreachable" }),
    },
  });
  const props: DesktopFrameProps = {
    engine,
    status: { state: "serving", mode: "cloud" },
    session: "live",
    sessionRefused: false,
    sealFailed: false,
    paired: false,
    hostLabel: null,
    freshness: null,
    account: "account",
    storage: null,
    mayLinkOut: false,
    manageOffered: false,
    withdrawManage: noChange,
    rereadAccess: noChange,
    reuseSweeps: [],
    recheckSweeps: async () => undefined,
    ai: null,
    setAi: noChange,
    onStatus: noChange,
    openOverlay: noChange,
    takeOver: noChange,
    firstRunOpen: false,
    firstRun: undefined,
    takesMailLinks: true,
    scope: "account",
    onUnread: noChange,
    liveBody: async () => ({ kind: "refused", reason: "gone" }),
    links: linkSlot(),
    connection: { read: () => null, subscribe: () => noChange },
    ...over,
  };
  await act(async () => {
    render(
      <DesktopLocale>
        <ThemeProvider>
          <ToastHost>
            <DesktopFrame {...props} />
          </ToastHost>
        </ThemeProvider>
      </DesktopLocale>,
    );
  });
  await tick(3000);
  // The Settings place is a lazy chunk: under load its first mount takes longer than the default second.
  await vi.waitFor(() => screen.getByRole("navigation", { name: en.settings.navAria }), { timeout: 30_000 });
  return within(screen.getByRole("navigation", { name: en.settings.navAria }));
}

/** Each entry's name and the words of the line it is described by. */
function lines(menu: ReturnType<typeof within>) {
  return menu
    .getAllByRole("button")
    .filter((row) => row.hasAttribute("data-entry"))
    .map((row) => ({
      name: row.getAttribute("aria-label") ?? "",
      line: document.getElementById(row.getAttribute("aria-describedby") ?? "")?.textContent?.trim() ?? "",
    }));
}

const CLOUD: Partial<DesktopFrameProps> = {
  // The copy on this computer names an account of its own, never the one behind the session.
  status: { state: "serving", mode: "cloud", mailboxId: "mailbox-1", accountId: "this-computers-own" },
  scope: "mailbox-1",
  account: "acct-1",
  hostedAddress: "person@example.test",
  hostedDisplayName: "Robin Example",
  mayLinkOut: true,
  manageOffered: true,
  lifecycleState: "trialing",
};

it("shows confirmed Cloud values and leaves unread rows blank", async () => {
  const menu = await mount(CLOUD);
  const entries = lines(menu);
  expect(entries.map((entry) => entry.name)).toEqual(
    expect.arrayContaining([en.settings.tags, en.settings.billing, en.settings.security, en.settings.account]),
  );
  expect(entries.find(row=>row.name===en.settings.security)?.line).toBe("");
  expect(entries.find(row=>row.name===en.settings.billing)?.line).toBe("Trial");
  expect(entries.find(row=>row.name===en.settings.account)?.line).toContain("Robin Example");
}, SLOW);

it("says the plan's standing and the signed-in account on the Cloud window", async () => {
  const menu = await mount(CLOUD);
  const subscription = within(menu.getByRole("button", { name: en.settings.billing }));
  expect(subscription.getByText(en.settings.webStatus_trialing)).toBeTruthy();
  const account = within(menu.getByRole("button", { name: en.settings.account }));
  expect(account.getByText("Robin Example")).toBeTruthy();
  expect(account.getByText("person@example.test")).toBeTruthy();
}, SLOW);

it("calls an overdue payment out on the Subscription entry", async () => {
  const menu = await mount({ ...CLOUD, lifecycleState: "past_due" });
  const subscription = menu.getByRole("button", { name: en.settings.billing });
  expect(within(subscription).getByText(en.settings.webStatus_past_due)).toBeTruthy();
  expect(subscription.hasAttribute("data-unread")).toBe(true);
}, SLOW);

it("keeps missing local values blank", async () => {
  const menu = await mount({ status: { state: "serving", mode: "local" }, session: "out", account: null });
  const entries = lines(menu);
  expect(entries.length).toBeGreaterThan(3);
  expect(entries.find(row=>row.name===en.settings.help)?.line).toBe("");
  expect(entries.find(row=>row.name===en.settings.general)?.line).toContain("English");
}, SLOW);


it("shows the confirmed plan and enrolled factors in the Cloud window",async()=>{
 const menu=await mount({...CLOUD,lifecycleState:"active",planFacts:{plan:"pro",interval:"month"},factors:{totp:true,webauthn:true,recoveryCodes:true,recoveryCount:4}});
 const entries=lines(menu);
 expect(entries.find(row=>row.name===en.settings.billing)?.line).toContain("Pro");
 expect(entries.find(row=>row.name===en.settings.billing)?.line).toContain("Monthly");
 expect(entries.find(row=>row.name===en.settings.security)?.line).toContain("4 recovery codes left");
},SLOW);

it("says the account's devices, second factor and name on the Cloud window, as the web does", async () => {
  const menu = await mount(
    { ...CLOUD, factors: { totp: true, webauthn: false, recoveryCodes: true, recoveryCount: 10 } },
    [
      { id: "one", kind: "web", label: "Office browser", named: true },
      { id: "two", kind: "desktop-macos", label: "ohmail for Mac", current: true },
    ],
  );
  const line = (name: string) => lines(menu).find((row) => row.name === name)?.line ?? "";
  await vi.waitFor(() => expect(line(en.settings.devices)).toContain("2 devices"));
  expect(line(en.settings.devices)).toContain("Office browser");
  expect(line(en.settings.security)).toContain("Two-factor on");
  expect(line(en.settings.security)).toContain("10 recovery codes left");
  expect(line(en.settings.account)).toContain("Robin Example");
}, SLOW);

it("says nothing of an account that is not the one behind the mounted mailbox", async () => {
  const menu = await mount(
    { ...CLOUD, scope: "another-mailbox", factors: { totp: true, webauthn: true } },
    [{ id: "one", kind: "web", label: "Office browser", named: true }],
  );
  await tick(50);
  for (const name of [en.settings.devices, en.settings.security, en.settings.account]) {
    expect(lines(menu).find((row) => row.name === name)?.line, name).toBe("");
  }
}, SLOW);

it("says nothing of an account whose session was refused", async () => {
  const menu = await mount({ ...CLOUD, sessionRefused: true, factors: { totp: true, webauthn: true } });
  for (const name of [en.settings.security, en.settings.account]) {
    expect(lines(menu).find((row) => row.name === name)?.line ?? "", name).toBe("");
  }
}, SLOW);

it("counts the devices again when the person comes back from the browser", async () => {
  const devices = [
    { id: "one", kind: "web", label: "Office browser", named: true },
    { id: "two", kind: "desktop-macos", label: "ohmail for Mac", current: true },
  ];
  const menu = await mount(CLOUD, devices);
  const line = () => lines(menu).find((row) => row.name === en.settings.devices)?.line ?? "";
  await vi.waitFor(() => expect(line()).toContain("2 devices"));
  devices.shift();
  act(() => void window.dispatchEvent(new Event("focus")));
  await vi.waitFor(() => expect(line()).not.toContain("2 devices"));
  expect(line()).not.toContain("Office browser");
  expect(line()).not.toBe("");
}, SLOW);
