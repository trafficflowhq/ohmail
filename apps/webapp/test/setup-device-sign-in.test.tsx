/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FirstRunAbout, FirstRunGround, FirstRunRow } from "@ohmail/app-logic/mailboxes/first-run/ground";
import { mailboxIdOfAnswer } from "@ohmail/app-logic/mailboxes/connect/subject";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { TextProvider } from "@ohmail/app/text";
import { Frame } from "../../../packages/app/src/frame/Frame.js";
import type { FrameHost } from "../../../packages/app/src/frame/contract.js";
import { NONE, type ConnectWire, type FirstRunWire, type HostCapabilities } from "../../../packages/app/src/host/index.js";
import { ConnectForm } from "../../../packages/app/src/mailboxes/connect/index.js";
import { firstRunStage, type FirstRunSlots } from "../../../packages/app/src/mailboxes/first-run/index.js";
import { fakeHost, NO_ENGINE } from "../../../packages/app/test/support/fake-host.js";
import { fakeAddress, movable } from "../../../packages/app/test/support/fake-window.js";
import messages from "../messages/en.json";
import {
  DEVICE_SIGN_IN_KEY, discardLegacyDeviceSignIn, retireDeviceSignIn, webDeviceSignIn,
} from "../app/(product)/mailbox/device-sign-in";
import { webConnectWire } from "../app/(product)/mailbox/connect-wire";
import { ApiError } from "../app/api-client";

/**
 * THE MICROSOFT SIGN-IN BY CODE, ON THE SETUP STAGE THAT NOW OWNS IT. Settings' "Connect Outlook" door is gone: adding a
 * mailbox is the first run's one way through (first setup, Run setup again, Add a mailbox). These cases mount that
 * stage (the app's Frame with its first-run stage, in its TextProvider) over the web's own connect wire and its
 * device-code ceremony, with only the two HTTP calls of the ceremony faked. They are the device-code guarantees the
 * Settings pane's suite held (`mailbox-oauth-pane.test.tsx`, origin/next), ported to the stage:
 *
 *  · a start refusal is said in catalogue words, never in the server's echoed sentence;
 *  · one grant, one handle: a started code retires the form that started it, and the record is the account's;
 *  · a terminal poll refusal ends the poll (the old tick of 6000 ms after it: the polls stay at 3);
 *  · another account's stored ceremony is neither painted nor polled.
 *
 * And the stage's rule: the code stays on screen and keeps polling during first setup, Run setup again
 * and Add a mailbox; after a reload it is offered again before the provider choice; an edit or a reconnect never
 * resumes it; Stop waiting and the code's expiry end the poll; nothing runs for an account the host has not confirmed.
 */

const ACCOUNT = "fixture-account";
const fake = vi.hoisted(() => ({
  owner: "fixture-account" as string | null,
  start: vi.fn(),
  poll: vi.fn(),
}));

vi.mock("../app/api-client", async (original) => {
  const actual = await original<typeof import("../app/api-client")>();
  return {
    ...actual,
    apiOwnerHolds: () => true,
    boundApiOwner: () => fake.owner,
    mailboxes: { ...actual.mailboxes, deviceOAuthStart: fake.start, deviceOAuthPoll: fake.poll },
  };
});

const copy: Record<string, string> = messages.mailboxes;
const LOGIN = "https://microsoft.com/devicelogin";
const settle = (): Promise<void> => act(async () => {});
const tick = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const polls = (): number => fake.poll.mock.calls.length;
const starts = (): number => fake.start.mock.calls.length;
const stored = (): unknown => JSON.parse(sessionStorage.getItem(DEVICE_SIGN_IN_KEY) ?? "null");
const tile = (): HTMLElement | null =>
  screen.queryByRole("button", {
    name: (name) => name === messages.providerPicker.microsoftShort || /Microsoft 365/.test(name),
  });
const button = (name: string): HTMLElement | null => screen.queryByRole("button", { name });
const press = async (el: HTMLElement | null): Promise<void> => {
  expect(el, "the requested control is available").not.toBeNull();
  fireEvent.click(el!);
  await settle();
  await settle();
};
const text = (): string => document.body.textContent ?? "";

const started = (code: string, state = "fixture-device") => ({
  state,
  userCode: code,
  verificationUri: LOGIN,
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
  intervalMs: 5000,
});
const pending = (code: string) => ({ status: "pending", retryAfterMs: 5000, userCode: code, verificationUri: LOGIN });
const keep = (account: string, deadline = Date.now() + 900_000): void =>
  sessionStorage.setItem(DEVICE_SIGN_IN_KEY, JSON.stringify({ handle: "fixture-resume", deadline, account }));

/** The web's own connect wire on the app's page, its ceremony the module the Settings pane used to drive. */
function door(): ConnectWire {
  const wire = webConnectWire({ owner: () => fake.owner, returned: "page", device: webDeviceSignIn });
  if (wire.signIn === NONE) throw new Error("the web wire has a sign-in");
  /* This server has no Entra registration of its own: the device door is the Microsoft way. */
  return {
    ...wire,
    signIn: {
      ...wire.signIn,
      ways: async () => ({ microsoft: { redirect: false, device: true }, google: { redirect: false, device: false } }),
    },
  };
}

const MAILBOX: FirstRunRow = {
  id: mailboxIdOfAnswer("mbx-1") as MailboxId,
  address: "me@lichtgrat.example",
  organizerRole: "organizer",
  organizedBy: null,
  organizerChecked: true,
  organizeConsentedAt: null,
  initialImportCompletedAt: null,
  importOver: false,
};
const ABOUT: FirstRunAbout = {
  queuedSenders: 0,
  pull: { screened: 0, history: 0, pulled: 0, whole: false },
  sender: null,
  queueSettling: false,
  rereadQueue: async () => {},
};

/** The first-run stage in the app's Frame, over a host that confirms `account` (or none) as its scope's. */
function setup(at: string, o: { rows?: FirstRunRow[]; account?: string | null; connect?: ConnectWire } = {}) {
  const facts = movable<FirstRunGround>({
    rows: o.rows ?? [],
    account: { onboardingCompletedAt: null },
    accountOrganizer: null,
    about: () => ABOUT,
    refresh: async () => {},
    drawn: () => {},
  });
  function useGround(): FirstRunGround {
    return useSyncExternalStore(facts.subscribe, facts.read);
  }
  const slots: FirstRunSlots = { factor: NONE, pair: NONE, aiProvider: NONE, calendar: NONE, ground: useGround };
  const verbs: FirstRunWire = {
    ai: "unset",
    probeMessage: () => null,
    organize: async () => "stored",
    complete: async () => {},
    setAiEnabled: async () => {},
  };
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: ACCOUNT,
    account: o.account === undefined ? ACCOUNT : o.account,
    stages: { firstRun: firstRunStage(slots) },
    address: fakeAddress(at),
  });
  const capabilities: HostCapabilities = { ...made.host.capabilities, firstRunDoor: "selfhost" };
  const host: FrameHost = { ...made.host, capabilities, wires: { ...made.host.wires, firstRun: verbs, connect: o.connect ?? door() } };
  render(
    <TextProvider locale="en" messages={messages as never} timeZone="UTC">
      <Frame host={host} />
    </TextProvider>,
  );
  return made.address;
}

/** First setup's mailbox step: the welcome's start, then the provider choice. */
async function firstSetup(): Promise<void> {
  setup("#/first-run");
  await settle();
  await press(screen.getByRole("button", { name: new RegExp(`^${messages.onboarding.welcomeStart}`) }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  fake.owner = ACCOUNT;
  fake.start.mockReset();
  fake.poll.mockReset();
  fake.poll.mockImplementation(async ({ state }: { state: string }) =>
    pending(state === "fixture-resume" ? "CODE-OLD" : "CODE-1"),
  );
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  retireDeviceSignIn();
  vi.useRealTimers();
});

describe("Microsoft redirect from setup", () => {
  it.each(["first-run", "add"])("switches the %s form from manual IMAP after Microsoft 365 discovery", async (mode) => {
    let discovered: (value: unknown) => void = () => {};
    const discovery = new Promise((resolve) => { discovered = resolve; });
    const wire = webConnectWire({ owner: () => ACCOUNT, returned: "page" });
    if (wire.signIn === NONE) throw new Error("the web wire has a sign-in");
    const start = vi.fn(async () => ({ ok: true, value: "leaving" }) as const);
    const discover = vi.fn(() => discovery);
    const connect: ConnectWire = {
      ...wire,
      discover,
      signIn: {
        ...wire.signIn,
        ways: async () => ({ microsoft: { redirect: true, device: false } }),
        start,
      },
    };
    setup(mode === "add" ? "#/first-run/add" : "#/first-run", {
      rows: mode === "add" ? [MAILBOX] : [],
      connect,
    });
    await settle();
    if (mode === "first-run") {
      await press(screen.getByRole("button", { name: new RegExp(`^${messages.onboarding.welcomeStart}`) }));
    }
    fireEvent.change(screen.getByRole("textbox", { name: messages.onboarding.address }), {
      target: { value: ["fixture", "work.example"].join("@") },
    });
    await press(screen.getByRole("button", { name: messages.providerPicker.otherShort }));
    expect(screen.getByLabelText(messages.onboarding.password)).toBeTruthy();
    await tick(800);
    expect(discover).toHaveBeenCalledWith("work.example", expect.any(AbortSignal));
    await act(async () => { discovered({ preset: "microsoft" }); });
    const go = screen.getByRole("button", { name: copy.oauthContinue });
    expect(screen.queryByLabelText(messages.onboarding.password)).toBeNull();
    expect(screen.queryByRole("button", { name: copy.microsoftUseAppPassword })).toBeNull();
    await press(go);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      purpose: mode === "add" ? "add" : "firstRun",
      provider: "microsoft",
    }));
  });
});

describe("a started code retires the form, and its refusals are the catalogue's", () => {
  it("start refusals, one grant and one handle, the retry notice, and no poll after a terminal refusal", async () => {
    await firstSetup();
    await press(tile());

    const echoedStart = "Start response included a synthetic sign-in value.";
    fake.start.mockRejectedValue(new ApiError(503, "oauth_device_unconfigured", echoedStart));
    await press(button(copy.oauthContinue!));
    const refusal = screen.getByRole("alert").textContent;
    expect(refusal?.includes(echoedStart), "the setup start alert must use catalogue copy").toBe(false);
    expect(refusal).toBe(copy.device_unconfigured);
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();

    fake.start.mockRejectedValue(new ApiError(503, "unknown_device_refusal", echoedStart));
    await press(button(copy.oauthContinue!));
    expect(screen.getByRole("alert").textContent).toBe(copy.oauth_consent_failed);
    expect(text().includes(echoedStart)).toBe(false);
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();

    fake.start.mockRejectedValue(new ApiError(503, "oauth_device_unconfigured", echoedStart));
    await press(button(copy.oauthContinue!));
    expect(text().includes(echoedStart), "the provider choice must also use catalogue copy").toBe(false);
    expect(screen.getByRole("alert").textContent).toBe(copy.device_unconfigured);
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();

    fake.start.mockReset();
    fake.start.mockResolvedValue(started("CODE-1"));
    await press(button(copy.oauthContinue!));

    expect(text(), "the code the person has to type is not on screen").toContain("CODE-1");
    expect(tile(), "the connect form stood beside the code").toBeNull();
    expect(button(copy.oauthContinue!), "Continue came back over a live ceremony").toBeNull();
    // …and there is nothing left to press twice: one grant, one handle.
    expect(starts()).toBe(1);
    const record = stored();
    expect(record).toEqual({ handle: "fixture-device", deadline: expect.any(Number), account: ACCOUNT });
    expect(polls()).toBe(1);

    const echoedPoll = "Poll response repeated CODE-1.";
    fake.poll.mockRejectedValue(new ApiError(503, "upstream_unavailable", echoedPoll));
    await tick(4_000);
    expect(polls()).toBe(1);
    await tick(1_000);
    expect(polls()).toBe(2);
    expect(text().includes(echoedPoll), "the retry notice must use catalogue copy").toBe(false);
    expect(screen.getByText(copy.device_poll_retry!)).toBeTruthy();
    expect(screen.getAllByText("CODE-1", { exact: true })).toHaveLength(1);
    expect(stored()).toEqual(record);

    // A terminal refusal replaces the code with a catalogue message that outlives it.
    fake.poll.mockRejectedValue(new ApiError(400, "oauth_device_state_invalid", echoedPoll));
    await tick(5_000);
    expect(polls()).toBe(3);
    expect(text().includes("CODE-1"), "the alert must not repeat the retired code").toBe(false);
    expect(screen.getByRole("alert").textContent).toBe(copy.device_state_invalid);
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();
    await tick(6_000);
    expect(polls()).toBe(3);
    expect(screen.getByRole("alert").textContent).toBe(copy.device_state_invalid);
  });

  it("another account's stored ceremony is neither painted nor polled", async () => {
    keep("other-fixture-account");
    sessionStorage.setItem("ohmail.deviceCeremony", JSON.stringify({ userCode: "CODE-OLD" }));
    /* The web shell's load drops the older pane's record before anything mounts (CloudShell). */
    discardLegacyDeviceSignIn();
    for (const at of ["#/first-run/add", "#/first-run"]) {
      setup(at, { rows: at === "#/first-run" ? [] : [MAILBOX] });
      await settle();
      await tick(10_000);
      expect(text()).not.toContain("CODE-OLD");
      expect(polls()).toBe(0);
      expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();
      expect(sessionStorage.getItem("ohmail.deviceCeremony")).toBeNull();
      cleanup();
    }
  });
});

describe("the code stays with setup: first setup, Run setup again and Add a mailbox", () => {
  it("first setup keeps the code it started and keeps polling it", async () => {
    await firstSetup();
    await press(tile());
    fake.start.mockResolvedValue(started("CODE-1"));
    await press(button(copy.oauthContinue!));
    expect(screen.getAllByText("CODE-1", { exact: true })).toHaveLength(1);
    for (const expected of [2, 3, 4]) {
      await tick(5_000);
      expect(polls()).toBe(expected);
      expect(screen.getAllByText("CODE-1", { exact: true })).toHaveLength(1);
    }
  });

  it("Run setup again reaches the add on the stage, and the code it starts stays and is polled", async () => {
    const address = setup("#/first-run/again", { rows: [MAILBOX] });
    await settle();
    await press(screen.getByRole("button", { name: messages.onboarding.setupMenu }));
    await press(screen.getByRole("menuitem", { name: new RegExp(`^${messages.onboarding.restart}`) }));
    await press(screen.getByRole("button", { name: new RegExp(`^${messages.onboarding.restartKeep}`) }));
    await press(screen.getByRole("button", { name: messages.onboarding.addMailbox }));
    await press(tile());
    fake.start.mockResolvedValue(started("CODE-1"));
    await press(button(copy.oauthContinue!));
    expect(screen.getAllByText("CODE-1", { exact: true })).toHaveLength(1);
    expect(address.read(), "the code sent the person away from setup").toBe("#/first-run/add");
    await tick(5_000);
    expect(polls()).toBe(2);
    expect(screen.getAllByText("CODE-1", { exact: true })).toHaveLength(1);
  });

  for (const [at, rows] of [
    ["#/first-run", []],
    ["#/first-run/add", [MAILBOX]],
  ] as const) {
    it(`${at}: after a reload the kept code is offered before the provider choice, and polled`, async () => {
      keep(ACCOUNT);
      setup(at, { rows: [...rows] });
      await settle();
      if (at === "#/first-run")
        await press(screen.getByRole("button", { name: new RegExp(`^${messages.onboarding.welcomeStart}`) }));
      await settle();
      expect(polls()).toBe(1);
      expect(screen.getAllByText("CODE-OLD", { exact: true })).toHaveLength(1);
      expect(tile(), "the provider choice stood over the resumed code").toBeNull();
      await tick(5_000);
      expect(polls()).toBe(2);
      expect(screen.getAllByText("CODE-OLD", { exact: true })).toHaveLength(1);
    });
  }

  it("Stop waiting ends the poll and forgets the handle", async () => {
    keep(ACCOUNT);
    setup("#/first-run/add", { rows: [MAILBOX] });
    await settle();
    expect(screen.getAllByText("CODE-OLD", { exact: true })).toHaveLength(1);
    await press(button(copy.deviceStopWaiting!));
    expect(text()).not.toContain("CODE-OLD");
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();
    expect(tile(), "the provider choice comes back").toBeTruthy();
    const after = polls();
    await tick(30_000);
    expect(polls()).toBe(after);
  });

  it("an expired code ends the poll and says so", async () => {
    keep(ACCOUNT, Date.now() + 7_000);
    setup("#/first-run/add", { rows: [MAILBOX] });
    await settle();
    expect(polls()).toBe(1);
    await tick(5_000);
    expect(polls()).toBe(2);
    await tick(5_000);
    expect(polls(), "a poll went out past the code's deadline").toBe(2);
    expect(text()).not.toContain("CODE-OLD");
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain(copy.device_expired);
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();
    await tick(30_000);
    expect(polls()).toBe(2);
  });

  it("an account the host has not confirmed is offered no kept code: nothing painted, polled or spent", async () => {
    keep(ACCOUNT);
    setup("#/first-run/add", { rows: [MAILBOX], account: null });
    await settle();
    await tick(10_000);
    expect(text()).not.toContain("CODE-OLD");
    expect(polls()).toBe(0);
    expect(stored(), "the record was spent by a frame that may not run it").toMatchObject({ account: ACCOUNT });
  });
});

describe("an edit or a reconnect never resumes the kept code", () => {
  const subject = {
    id: mailboxIdOfAnswer("mbx-7") as MailboxId,
    address: "old@lichtgrat.example",
  };
  for (const purpose of [
    { kind: "reconnect", mailbox: { ...subject, provider: "microsoft", signsIn: "provider" } },
    { kind: "edit", mailbox: { ...subject, provider: "imap", signsIn: "password" } },
  ] as const) {
    it(`${purpose.kind}: the kept code is not painted, not polled and not spent`, async () => {
      keep(ACCOUNT);
      render(
        <TextProvider locale="en" messages={messages as never} timeZone="UTC">
          <ConnectForm ask={{ purpose, deviceReady: true, onDone: () => {} }} door={door()} factor={NONE} />
        </TextProvider>,
      );
      await settle();
      await tick(10_000);
      expect(text()).not.toContain("CODE-OLD");
      expect(polls()).toBe(0);
      expect(stored()).toMatchObject({ handle: "fixture-resume", account: ACCOUNT });
    });
  }

  it("a reconnect by code for an account the host has not confirmed starts nothing", async () => {
    render(
      <TextProvider locale="en" messages={messages as never} timeZone="UTC">
        <ConnectForm
          ask={{
            purpose: {
              kind: "reconnect",
              mailbox: { ...subject, provider: "microsoft", signsIn: "provider" },
            },
            deviceReady: false,
            onDone: () => {},
          }}
          door={door()}
          factor={NONE}
        />
      </TextProvider>,
    );
    await settle();
    fake.start.mockResolvedValue(started("CODE-1"));
    await press(within(document.body).getByRole("button", { name: copy.oauthReconnect }));
    expect(starts()).toBe(0);
    expect(text()).not.toContain("CODE-1");
    expect(sessionStorage.getItem(DEVICE_SIGN_IN_KEY)).toBeNull();
  });
});
