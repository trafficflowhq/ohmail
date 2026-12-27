/** @vitest-environment jsdom */
/**
 * SETTINGS › SECURITY, DEVICES AND ACCOUNT ON THE WINDOW SIGNED IN TO AN ACCOUNT: the web's own rows over what the
 * account answered, and nothing else. Every change on them needs a second factor, so every verb opens the same section
 * in the browser, once, and no request of this window changes anything. Where the account's facts are not known here,
 * the card with the one way out stands in their place.
 */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { OhmailEngine } from "@ohmail/client-engine";
import { TextProvider } from "@ohmail/app/text";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTestCatalogue, de, en, installTestCatalogue } from "../../../test/support/web-catalogues.js";
import { installConfirmEnv, ISO, ROSTER, storeWith, teardownConfirmEnv } from "../../../test/support/web-mail-fixtures.js";
import { DesktopFrame, type DesktopFrameProps } from "../src/DesktopFrame";
import { linkSlot } from "../src/link-in";
import { DOORS, plantShell, type Pipe } from "./_doors-harness.js";

vi.mock("../src/local-mailbox-facts", async () => ({
  ...(await vi.importActual<typeof import("../src/local-mailbox-facts")>("../src/local-mailbox-facts")),
  readMailboxFacts: async () => ROSTER,
}));

type Section = "security" | "devices" | "account";
type Answers = Readonly<Record<string, unknown>>;

const noChange = () => undefined;
const SLOW = 60_000;
const DAY = new Date(Date.UTC(2026, 10, 3, 9)).toISOString();

/** What the account answers: two passkeys, a phone, two other browsers and a code not used yet. */
const ANSWERS: Answers = {
  "/auth/passkeys": { items: [
    { id: "desk", label: "Desk", createdAt: DAY, lastUsedAt: null },
    { id: "bag", label: "Travel", createdAt: DAY, lastUsedAt: DAY },
  ] },
  "/devices": { items: [
    { id: "web-1", kind: "web", label: "", named: false, current: false, createdAt: DAY, lastSeenAt: DAY },
    { id: "here", kind: "desktop-linux", label: "ohmail for Linux", named: true, current: true, createdAt: DAY, lastSeenAt: DAY },
    { id: "phone", kind: "mobile-ios", label: "Robin's phone", named: true, current: false, createdAt: DAY, lastSeenAt: DAY },
    { id: "web-2", kind: "web", label: "", named: false, current: false, createdAt: DAY, lastSeenAt: DAY },
  ] },
  "/pair": { items: [
    { id: "code", grant: "device-pair", status: "live", label: "Kitchen", expiresAt: DAY },
    { id: "spent", grant: "device-pair", status: "used", label: "Old", expiresAt: DAY },
    { id: "guest", grant: "invite", status: "live", label: "Guest", expiresAt: DAY },
  ] },
};
const FACTORS = { totp: true, webauthn: true, recoveryCodes: true, recoveryCount: 10 };

/** The copy on this computer carries an account id of its own, never the one behind the session. */
const CLOUD: Partial<DesktopFrameProps> = {
  status: { ...DOORS["D-m"]({ id: "mailbox-1", address: "robin@mail.example" }), accountId: "this-computers-own" },
  scope: "mailbox-1",
  account: "acct-1",
  hostedAddress: "robin@account.example",
  hostedDisplayName: "Robin Example",
  factors: FACTORS,
};

let pipe: Pipe | null = null;
beforeEach(() => {
  // Each section is a chunk of its own: under load its first mount takes longer than the default second.
  configure({ asyncUtilTimeout: 15_000 });
  installConfirmEnv();
  vi.useRealTimers();
});
afterEach(async () => {
  cleanup();
  pipe?.unplant();
  pipe = null;
  clearTestCatalogue();
  window.history.replaceState(null, "", "/");
  await teardownConfirmEnv();
});

const engine = async () => new OhmailEngine({
  store: await storeWith([], []),
  adapter: {
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: ISO,
    }),
    fetchBody: async () => ({
      text: "", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null,
    }),
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unreachable" }),
  },
});

/** The window on one section over an account that answers `answers`; `browser` stands for the shell's own opening. */
async function mount(
  section: Section, over: Partial<DesktopFrameProps> = {}, answers: Answers = ANSWERS, locale: "en" | "de" = "en",
) {
  let answered = answers;
  const props = { ...CLOUD, ...over };
  pipe = plantShell(props.status!, async (request) => {
    const body = answered[new URL(request.url).pathname];
    return body === undefined ? new Response("{}", { status: 404 }) : Response.json(body);
  }, "fixture");
  const shell = (globalThis as unknown as {
    __TAURI_INTERNALS__: { invoke(command: string, payload?: Record<string, unknown>): Promise<unknown> };
  }).__TAURI_INTERNALS__;
  const { invoke } = shell;
  const browser = vi.fn(async (_payload?: Record<string, unknown>): Promise<unknown> => undefined);
  shell.invoke = (command, payload) => command === "open_link" ? browser(payload) : invoke(command, payload);
  window.location.hash = `#/settings/${section}`;
  const all: DesktopFrameProps = {
    engine: await engine(),
    status: { state: "serving", mode: "cloud" },
    session: "live",
    sessionRefused: false,
    sealFailed: false,
    paired: false,
    hostLabel: null,
    freshness: null,
    account: null,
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
    scope: "mailbox-1",
    onUnread: noChange,
    liveBody: async () => ({ kind: "refused", reason: "gone" }),
    links: linkSlot(),
    connection: { read: () => null, subscribe: () => noChange },
    ...props,
  };
  const messages = installTestCatalogue(locale);
  render(
    <IntlProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
      <TextProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
        <ThemeProvider>
          <ToastHost>
            <DesktopFrame {...all} />
          </ToastHost>
        </ThemeProvider>
      </TextProvider>
    </IntlProvider>,
  );
  /* Asked anew each time: the card and the rows each stand in a column of their own. */
  const pane = () => within(screen.getByRole("region", { name: messages.settings[section] }));
  const found = (role: string, name: string) => waitFor(() => pane().getByRole(role, { name }));
  return { pane, found, browser, answer: (next: Answers) => { answered = next; } };
}

const out = (name: string) => `${name} · ${en.settings.webOpen}`;
const card = (section: Section) =>
  ({ security: en.settings.webSecurityTitle, devices: en.settings.webDevicesTitle, account: en.settings.webAccountTitle })[section];
const pressed = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
/** What left the window that is no read: nothing on these pages may. */
const writes = () => (pipe?.asked ?? []).filter((line) => !line.startsWith("GET "));

/** The verb opens this section in the browser, once, and nothing was sent and nothing opened here. */
async function leaves(browser: ReturnType<typeof vi.fn>, section: Section, button: HTMLElement) {
  const before = writes();
  browser.mockClear();
  await pressed(button);
  expect(browser.mock.calls).toEqual([[{ key: section }]]);
  expect(writes()).toEqual(before);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector("input[type=password], input[autocomplete=one-time-code]")).toBeNull();
}

describe("Security on the desktop", () => {
  it("shows the web's lines, and each verb opens Security in the browser once", async () => {
    const { pane, found, browser } = await mount("security");
    const { security: t, accountSecurity: own } = en;
    const codes = within(await found("group", t.codesTitle));
    expect(codes.getByText("10 unused")).toBeTruthy();
    expect(within(pane().getByRole("group", { name: t.totpTitle })).getByText(own.on)).toBeTruthy();
    expect(await found("group", "Desk")).toBeTruthy();
    expect(pane().getByRole("group", { name: "Travel" })).toBeTruthy();
    expect(pane().queryByRole("heading", { name: card("security") })).toBeNull();
    expect(browser).not.toHaveBeenCalled();

    for (const name of [t.codesReplace, own.addPasskey, t.totpReplace, t.totpRemove]) {
      await leaves(browser, "security", pane().getByRole("button", { name: out(name) }));
    }
    for (const verb of [own.rename, own.remove]) {
      await pressed(pane().getByRole("button", { name: own.passkeyMore.replace("{name}", "Desk") }));
      await leaves(browser, "security", screen.getByRole("menuitem", { name: out(verb) }));
    }
  }, SLOW);

  it("offers a first passkey, an authenticator and codes where none is enrolled", async () => {
    const { pane, found, browser } = await mount("security", {
      factors: { totp: false, webauthn: false, recoveryCodes: false, recoveryCount: 0 },
    });
    const { security: t, accountSecurity: own } = en;
    expect(within(await found("group", t.codesTitle)).getByText(own.codesNoneUnused)).toBeTruthy();
    expect(within(pane().getByRole("group", { name: t.totpTitle })).getByText(own.notSetUp)).toBeTruthy();
    expect(pane().getByRole("group", { name: own.passkey })).toBeTruthy();
    expect(pipe?.asked).not.toContain("GET /auth/passkeys");
    for (const name of [t.codesGenerate, own.addPasskey, t.totpAdd]) {
      await leaves(browser, "security", pane().getByRole("button", { name: out(name) }));
    }
  }, SLOW);

  it("says that a passkey stands where their list did not come", async () => {
    const { pane, found } = await mount("security", {}, {});
    const { accountSecurity: own } = en;
    expect(within(await found("group", own.passkey)).getByText(own.on)).toBeTruthy();
    expect(pane().queryByRole("button", { name: out(own.addPasskey) })).toBeNull();
  }, SLOW);

  it("says that a passkey stands where their list holds an empty row", async () => {
    const { pane, found } = await mount("security", {}, { ...ANSWERS, "/auth/passkeys": { items: [null] } });
    await found("button", out(en.security.codesReplace));
    expect(pane().getByText(en.accountSecurity.passkey)).toBeTruthy();
  }, SLOW);

  it("reads German where the window is German", async () => {
    const { pane, found, browser } = await mount("security", {}, ANSWERS, "de");
    const { security: t, accountSecurity: own, settings } = de;
    const codes = within(await found("group", t.codesTitle));
    expect(codes.getByText(own.codesLeft.replace("{count, number}", "10"))).toBeTruthy();
    const replace = codes.getByRole("button", { name: `${t.codesReplace} · ${settings.webOpen}` });
    expect(replace.textContent).toBe(own.replace);
    await leaves(browser, "security", replace);
    browser.mockRejectedValueOnce(new Error("No browser"));
    await pressed(replace);
    expect(pane().getByText(settings.webNoBrowser)).toBeTruthy();
  }, SLOW);
});

describe("Devices on the desktop", () => {
  it("lists what is signed in, this computer first, and each verb opens Devices in the browser once", async () => {
    const { pane, found, browser } = await mount("devices");
    const { devices: t } = en;
    const here = await found("group", "ohmail for Linux");
    expect(within(here).getByText(en.accountOwn.ownComputer)).toBeTruthy();
    expect(within(here).queryByRole("button")).toBeNull();
    const phone = within(pane().getByRole("group", { name: "Robin's phone" }));
    const browsers = within(pane().getByRole("group", { name: "2 other web sessions" }));
    const code = within(await found("group", "Kitchen"));
    expect(pane().queryByRole("group", { name: "Old" })).toBeNull();
    expect(pane().queryByRole("group", { name: "Guest" })).toBeNull();
    expect(pane().queryByRole("textbox")).toBeNull();
    expect(pane().queryByRole("heading", { name: card("devices") })).toBeNull();

    await leaves(browser, "devices", phone.getByRole("button", { name: out(t.remove) }));
    await leaves(browser, "devices", browsers.getByRole("button", { name: out(t.webGroupAction) }));
    await leaves(browser, "devices", code.getByRole("button", { name: out(t.revoke) }));
    await leaves(browser, "devices", screen.getByRole("button", { name: out(t.addAction) }));
  }, SLOW);

  it("shows a change made in the browser once the window is back, and the menu's line with it", async () => {
    const { pane, found, answer } = await mount("devices");
    await found("group", "Robin's phone");
    const menu = within(screen.getByRole("navigation", { name: en.settings.navAria }));
    const line = () => menu.getByRole("button", { name: en.settings.devices }).textContent;
    expect(line()).toContain("4 devices");
    const { items } = ANSWERS["/devices"] as { items: { id: string }[] };
    answer({ ...ANSWERS, "/devices": { items: items.filter(({ id }) => id !== "phone") } });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(pane().queryByRole("group", { name: "Robin's phone" })).toBeNull());
    expect(line()).toContain("3 devices");
  }, SLOW);

  it("goes back to the card once the account cannot be read", async () => {
    const { pane, found, answer } = await mount("devices");
    await found("group", "Robin's phone");
    answer({});
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await found("heading", card("devices"))).toBeTruthy();
    expect(pane().queryByRole("group", { name: "Robin's phone" })).toBeNull();
    const menu = within(screen.getByRole("navigation", { name: en.settings.navAria }));
    expect(menu.getByRole("button", { name: en.settings.devices }).textContent).not.toContain("4 devices");
  }, SLOW);

  it.each([
    ["lists nobody", { "/devices": { items: [] } }],
    ["holds an empty row", { "/devices": { items: [null] } }],
    ["holds a day that is none", { "/devices": { items: [{ id: "one", kind: "web", createdAt: {} }] } }],
  ])("keeps the card, and no count, where the answer %s", async (_what, odd) => {
    const { found } = await mount("devices", {}, { ...ANSWERS, ...odd });
    expect(await found("heading", card("devices"))).toBeTruthy();
    const menu = within(screen.getByRole("navigation", { name: en.settings.navAria }));
    expect(menu.getByRole("button", { name: en.settings.devices }).textContent).not.toMatch(/\d/);
  }, SLOW);

  it("lists the devices where only the codes cannot be read", async () => {
    const odd = { items: [{ id: "code", grant: "device-pair", status: "live", label: "Tablet", expiresAt: "soon" }] };
    const { pane, found } = await mount("devices", {}, { ...ANSWERS, "/pair": odd });
    await found("group", "Robin's phone");
    expect(pane().queryByText("Tablet")).toBeNull();
  }, SLOW);
});

describe("Account on the desktop", () => {
  it("says who is signed in, and the password and the erase open Account in the browser once", async () => {
    const { pane, found, browser } = await mount("account");
    expect(await found("heading", "Robin Example")).toBeTruthy();
    expect(pane().getByText(en.accountOwn.managed)).toBeTruthy();
    const who = within(pane().getByRole("group", { name: en.accountOwn.signedInLabel }));
    expect(who.getByText("robin@account.example")).toBeTruthy();
    expect(pane().queryByRole("heading", { name: card("account") })).toBeNull();
    for (const name of [en.passwordChange.submit, en.account.begin]) {
      await leaves(browser, "account", pane().getByRole("button", { name: out(name) }));
    }
  }, SLOW);

  it("leads to where this computer signs out, and signs nothing out itself", async () => {
    const { browser } = await mount("account");
    const bar = within(await screen.findByRole("toolbar", { name: en.accountOwn.ownComputer }));
    const before = writes();
    await pressed(bar.getByRole("button", { name: en.account.signOut }));
    expect(window.location.hash).toBe("#/settings/desktop");
    expect(browser).not.toHaveBeenCalled();
    expect(writes()).toEqual(before);
    expect(pipe?.commands).not.toContain("engine_logout");
  }, SLOW);
});

describe.each(["security", "devices", "account"] as const)("%s without the account's facts", (section) => {
  const stays = async (over: Partial<DesktopFrameProps>, answers?: Answers) => {
    const { pane, found, browser } = await mount(section, over, answers);
    expect(await found("heading", card(section))).toBeTruthy();
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    for (const told of ["Desk", "Robin's phone", "Kitchen", "robin@account.example", "10 unused"]) {
      expect(pane().queryByText(told), told).toBeNull();
    }
    expect(pane().getAllByRole("button")).toHaveLength(1);
    await leaves(browser, section, pane().getByRole("button", { name: en.settings.webOpen }));
  };

  it("keeps the card while nothing was read", () =>
    stays({ factors: undefined, hostedAddress: null, hostedDisplayName: null }, {}), SLOW);

  it("keeps the card for another mailbox than the one the session answered for", () =>
    stays({ scope: "mailbox-2" }), SLOW);

  it("keeps the card once the session was refused", () => stays({ sessionRefused: true }), SLOW);

  it("says so when no browser starts, and takes it back when one does", async () => {
    const { pane, browser } = await mount(section);
    const verb = () => pane().getAllByRole("button").find((each) => each.getAttribute("aria-label")?.endsWith(en.settings.webOpen))!;
    await waitFor(() => expect(verb()).toBeTruthy());
    browser.mockRejectedValueOnce(new Error("No browser"));
    await pressed(verb());
    expect(pane().getByText(en.settings.webNoBrowser)).toBeTruthy();
    await pressed(verb());
    expect(pane().queryByText(en.settings.webNoBrowser)).toBeNull();
    expect(browser).toHaveBeenCalledTimes(2);
  }, SLOW);

  it("opens it on a server of the person's own, in that server's words", async () => {
    const own = DOORS["D-s"]({ id: "mailbox-1", address: "robin@mail.example" });
    const { pane, browser } = await mount(section, { status: own });
    const verb = () => pane().getAllByRole("button").find((each) => each.getAttribute("aria-label")?.endsWith(en.settings.webOpenServer))!;
    await waitFor(() => expect(verb()).toBeTruthy());
    browser.mockRejectedValueOnce(new Error("No browser"));
    await pressed(verb());
    expect(browser.mock.calls).toEqual([[{
      key: `server-${section}`, expectedServer: own.cloudUrl, expectedAccount: "acct-1",
    }]]);
    expect(pane().getByText(en.settings.webNoBrowserServer)).toBeTruthy();
  }, SLOW);
});
