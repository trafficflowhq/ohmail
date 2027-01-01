/** @vitest-environment jsdom */
import { design } from "@ohmail/tokens/design";
import { act, createElement as h, useEffect, useImperativeHandle, type Ref } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ShellSession } from "../src/net/pairing";
import type { ShellViewHandle, ShellViewProps } from "../src/shell/shell-port";
import { mount } from "./_rendered-dom";

const fixture = vi.hoisted(() => {
  vi.stubEnv("EXPO_PUBLIC_OHMAIL_MAIL_SURFACE", "shell");
  return {
    session: null as ShellSession | null,
    next: null as ShellSession | null,
    connection: null as Connection | null,
    appState: "active",
    appStateListeners: new Set<(status: string) => void>(),
    readVerdicts: null as (() => Promise<string | null>) | null,
    paints: [] as string[],
    epoch: null as ShellViewProps["onEpoch"] | null,
    ask: null as ((request: object) => void) | null,
    posted: [] as Record<string, unknown>[],
    openURL: vi.fn(async (_url: string) => undefined),
  };
});

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  ActivityIndicator: () => null,
  useColorScheme: () => "dark",
  AppState: {
    get currentState() { return fixture.appState; },
    addEventListener: (_event: string, listener: (status: string) => void) => {
      fixture.appStateListeners.add(listener);
      return { remove: () => fixture.appStateListeners.delete(listener) };
    },
  },
  BackHandler: { addEventListener: () => ({ remove: () => undefined }), exitApp: () => undefined },
  Keyboard: { addListener: () => ({ remove: () => undefined }) },
  Linking: { openURL: fixture.openURL },
}));
vi.mock("expo-router", () => ({
  Redirect: () => null, router: {}, usePathname: () => "/shell", useFocusEffect: useEffect,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { HEX: "hex", BASE64: "base64" },
  digestStringAsync: async () => "0".repeat(64),
}));
vi.mock("expo-sqlite", () => ({ defaultDatabaseDirectory: "/data" }));
vi.mock("../src/state/servers-native", () => ({
  nativeServerProfiles: () => ({
    active: async () => fixture.session?.profile ?? null,
    list: async () => [fixture.session, fixture.next].flatMap((session) => session ? [session.profile] : []),
    setActive: async () => undefined,
    unresolvedSignOutNotices: async () => [],
  }),
  nativeFamilyDigest: async () => "",
  secureKV: () => ({
    get: async () => fixture.readVerdicts?.() ?? null,
    set: async () => undefined,
  }),
}));
vi.mock("../src/state/install-marker", () => ({ settleInstallGeneration: async () => ({ kind: "same-install" }) }));
vi.mock("../src/engine/native", () => ({ nativeEngineDeps: () => null }));
vi.mock("../src/ui/base", () => ({
  Txt: ({ children }: { children: string }) => h("span", null, children),
  Screen: ({ children }: { children: React.ReactNode }) => h("div", null, children),
  Scroller: ({ children }: { children: React.ReactNode }) => h("div", null, children),
  Button: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) =>
    h("button", { onClick: onPress, disabled }, label),
  useTopPad: () => 0,
}));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../src/ui/AccountWall", () => ({
  AccountWall: ({ facts }: { facts: AccessRefusedFacts }) => {
    useEffect(() => { fixture.paints.push("wall"); }, []);
    return h("h1", null, facts.lifecycle?.closedReason ?? "Account access is paused.");
  },
}));
vi.mock("../src/ui/posture", () => ({ usePosture: () => ({ hasFold: false, fold: null }) }));
vi.mock("../src/ui/posture/posture-native", () => ({ nativePosture: () => null }));
vi.mock("../src/switch/switch-native", () => ({ switchNative: () => null }));
vi.mock("../src/variant-native", async () => ({ APP: (await import("../src/variant")).variantOfAppId("app.ohmail") }));
vi.mock("../src/shell/doors", () => ({
  askNoticePermission: async () => "default",
  measureShellBackup: async () => "unknown",
  noticePermission: async () => "default",
  onShellWake: () => () => undefined,
}));
vi.mock("../src/engine/notification-permission-native", () => ({ nativeNotificationPermission: () => null }));
vi.mock("../src/engine/diagnostics-native", () => ({
  nativePhoneDiagnosticDeps: vi.fn(),
  shareDiagnosticFile: vi.fn(),
}));
vi.mock("../src/engine/backup-exclusion-native", () => ({ nativeBackupExclusion: () => null }));
vi.mock("../src/shell/file-save-native", () => ({ nativeFileSave: () => null, nativeFileShow: () => null, nativeSmall: () => null }));
vi.mock("../src/net/pairing", async (original) => ({
  ...await original<typeof import("../src/net/pairing")>(),
  connectShellById: async (_env: unknown, id: string) => ({
    kind: "shell",
    session: [fixture.session, fixture.next].find((session) => session?.profile.id === id),
  }),
  drainPendingWipes: async () => undefined,
  drainPendingSignOuts: async () => undefined,
  drainPendingWakeDrops: async () => undefined,
}));
vi.mock("../src/shell/shell-native", () => {
  const native = {
    webViewCheck: () => ({ installed: true, major: 133, listener: true, sealed: true }),
    setFamilies: async () => true,
    storagePaths: () => ({ keeper: "/keeper", webData: "/page" }),
  };
  return { shellNative: () => native, shellView: () => WebView };
});

import { captureWidgetLink } from "../src/calendar/opened";
import { BearerManagerRN } from "../src/net/bearer";
import Shell from "../app/shell";
import { IDENTITY_PROBE_DEADLINE_MS } from "../src/engine/boot";
import { type AccessRefusedFacts, accessLock, refusalIsStale, resetAccessLockForTests } from "../src/net/access-lock";
import { readAccess } from "../src/net/account";
import { BearerRegistry } from "../src/net/bearer-registry";
import { openTransport, type PairingEnv } from "../src/net/pairing";
import { resetUpdateAnswerForTests } from "../src/net/update-answer";
import { recordVerdict, resetAccessVerdictsForTests, storedVerdict, verdictsSettled } from "../src/state/access-verdict";
import { ServerProfileStore } from "../src/state/servers";
import { ConnectionProvider, useConnection, type Connection } from "../src/net/connection";
import { shellSessionOf } from "../src/net/pairing";
import { ShellScreen } from "../src/shell/ShellScreen";
import { WakeProvider } from "../src/state/wake";

function WebView({ scope, onEpoch, onMessage, ref }: ShellViewProps & { ref?: Ref<ShellViewHandle> }) {
  useImperativeHandle(ref, () => ({
    post: async (_epoch, text) => { fixture.posted.push(JSON.parse(text)); },
    openHeld: async () => false,
  }));
  useEffect(() => {
    if (scope === null) return;
    fixture.epoch = onEpoch;
    onEpoch({ nativeEvent: { epoch: "current" } });
    fixture.paints.push("mail");
    fixture.ask = (request) => onMessage({
      nativeEvent: {
        epoch: "current", origin: "https://appassets.androidplatform.net", mainFrame: true,
        data: JSON.stringify({ epoch: "current", scope, ...request }),
      },
    });
    fixture.ask({ id: 0, kind: "config" });
    fixture.ask({ id: 1, kind: "ready", place: "#/ohbox" });
  }, [scope]);
  return scope === null ? null : h("section", { role: "region", "aria-label": "Ohbox" });
}

function MailView() {
  const { state } = useConnection();
  return state.k === "shell" ? h(ShellScreen, { session: state.session }) : null;
}

afterEach(() => {
  fixture.openURL.mockClear();
  fixture.session = null;
  fixture.next = null;
  fixture.connection = null;
  fixture.appState = "active";
  fixture.appStateListeners.clear();
  fixture.readVerdicts = null;
  fixture.paints.length = 0;
  fixture.ask = null;
  fixture.epoch = null;
  resetAccessLockForTests();
  resetAccessVerdictsForTests();
  resetUpdateAnswerForTests();
  vi.useRealTimers();
  fixture.posted.length = 0;
  vi.unstubAllEnvs();
});

it("binds the account once its server answers again, with no change of network to prompt it", async () => {
  const origin = ["https:", "", "example.invalid"].join("/");
  /* The server's door is down at the start (the phone's network is up): the first identity reads fail. */
  let down = 2;
  let reads = 0;
  const bearer = new BearerManagerRN({
    origin,
    accessToken: ["fixture", "access"].join("-"),
    refreshToken: ["fixture", "refresh"].join("-"),
    vault: {
      save: async () => "landed", clear: async () => "landed",
      armAttempt: async () => "landed", oweSignOut: async () => false,
    },
    fetchImpl: async (url) => {
      switch (new URL(url).pathname) {
        case "/auth/session":
          if (down > 0) { down -= 1; throw new TypeError("Network request failed"); }
          return Response.json({ user: { accountId: "own" } });
        case "/mailboxes": reads += 1; return Response.json({ items: [] });
        default: throw new Error("Unexpected fixture request");
      }
    },
  });
  const profile = {
    id: "pairing", accountId: "own", origin, flavor: "managed", apiBase: null, pin: null,
    refreshToken: null, refreshAttempt: null,
  };
  const session = shellSessionOf({ kind: "paired", profile, bearer, fetch: bearer.fetch, apiBase: null });
  fixture.session = session;
  const view = mount(h(ConnectionProvider, null, h(WakeProvider, null, h(MailView))));
  try {
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(fixture.ask).not.toBeNull();
    });
    await vi.waitFor(() => expect(session.boundAccount()).toBe("own"), { timeout: 12_000, interval: 100 });
    expect(down).toBe(0);
    fixture.ask!({ id: 2, kind: "http", path: "/mailboxes", method: "GET", headers: [], body: null });
    await vi.waitFor(() => expect(reads).toBe(1));
    await vi.waitFor(() => expect(fixture.posted.some((entry) => entry.id === 2 && entry.status === 200)).toBe(true));
  } finally {
    view.unmount();
  }
}, 20_000);

const refusedAccess = {
  metered: true,
  access: "refused",
  lifecycle: { state: "closed", closedReason: "trial_ended" },
};
const openAccess = { metered: true, access: "open" };

function hold<T>() {
  let resolve!: (answer: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function managedPairing(
  answer: (path: string, signal: AbortSignal | undefined, init?: RequestInit) => Response | Promise<Response>,
  id = "one",
  flavor: ShellSession["profile"]["flavor"] = "managed",
) {
  const origin = "https://mail.example.test";
  const profile = {
    id, accountId: id, origin, flavor, apiBase: flavor === "selfhost" ? origin : null, pin: null,
    refreshToken: ["fixture", "refresh"].join("-"), refreshAttempt: null,
  };
  const bearers = new BearerRegistry();
  bearers.adoptRedeem(id, {
    origin,
    accountId: id,
    accessToken: ["fixture", "access"].join("-"),
    refreshToken: profile.refreshToken,
    vault: {
      save: async () => "landed", clear: async () => "landed",
      armAttempt: async () => "landed", oweSignOut: async () => false,
    },
    fetchImpl: async (url, init) => {
      const request = init as RequestInit | undefined;
      return answer(new URL(url).pathname, request?.signal ?? undefined, request);
    },
  });
  const profiles = new ServerProfileStore({ get: async () => null, set: async () => undefined, remove: async () => undefined });
  const opened = await openTransport({ bearers, profiles } as PairingEnv, profile);
  if (opened.kind !== "paired") throw new Error("Fixture pairing was refused");
  return shellSessionOf(opened);
}

const identityFor = (accountId: string) => Response.json({ user: { accountId } });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function Route() {
  fixture.connection = useConnection();
  return h(Shell);
}

async function launch() {
  const view = mount(h(ConnectionProvider, null, h(WakeProvider, null, h(Route))));
  await act(async () => {});
  expect(fixture.connection?.state.k).toBe("shell");
  return view;
}

function setAppState(status: string) {
  fixture.appState = status;
  for (const notify of fixture.appStateListeners) notify(status);
}

it("restores the letter after a renderer exit and lets a stalled replacement be reopened", async () => {
  vi.useFakeTimers();
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? Response.json(openAccess) : identityFor("one"),
  );
  const view = await launch();
  try {
    const place = "#/ohbox/m/letter";
    await act(async () => fixture.ask!({ id: 2, kind: "place", fragment: place }));
    await act(async () => fixture.epoch!({ nativeEvent: { epoch: "" } }));
    await act(async () => fixture.epoch!({ nativeEvent: { epoch: "current" } }));
    await act(async () => fixture.ask!({ id: 3, kind: "config" }));
    expect(fixture.posted.find((message) => message.id === 3)).toMatchObject({ place, recovering: true });
    await advance(30_000);
    const retry = view.el.querySelector("button");
    expect(retry?.textContent).toBe("Try again");
    expect(JSON.parse(retry!.parentElement!.dataset.style!)).toMatchObject({ backgroundColor: design.faces.paper.dark.ground });
    await act(async () => retry!.click());
    expect(fixture.paints).toEqual(["mail", "mail"]);
    await advance(30_000);
    expect(view.el.querySelector("button")).toBeNull();
  } finally { view.unmount(); }
});

it("accepts a late first draw after Home and never covers the recovered page again", async () => {
  vi.useFakeTimers();
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? Response.json(openAccess) : identityFor("one"),
  );
  const view = await launch();
  try {
    await act(async () => fixture.epoch!({ nativeEvent: { epoch: "" } }));
    await act(async () => fixture.epoch!({ nativeEvent: { epoch: "current" } }));
    await act(async () => setAppState("background"));
    await advance(31_000);
    await act(async () => setAppState("active"));
    await act(async () => fixture.ask!({ id: 2, kind: "ready", place: "#/ohbox" }));
    await advance(31_000);
    expect(view.el.querySelector("button")).toBeNull();
    expect(view.el.querySelector('[aria-label="Ohbox"]')).toBeTruthy();
  } finally { view.unmount(); }
});

it("returns to the list when a letter cannot reopen in time", async () => {
  vi.useFakeTimers();
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? Response.json(openAccess) : identityFor("one"),
  );
  const view = await launch();
  try {
    await act(async () => fixture.ask!({ id: 2, kind: "place", fragment: "#/ohbox/m/letter" }));
    await act(async () => fixture.epoch!({ nativeEvent: { epoch: "" } }));
    await advance(30_000);
    await act(async () => view.el.querySelector("button")!.click());
    expect(fixture.posted.filter((message) => message.id === 0).at(-1)).toMatchObject({ place: "#/ohbox" });
    await advance(31_000);
    expect(view.el.querySelector("button")).toBeNull();
  } finally { view.unmount(); }
});

it("opens setup on the configured managed server", async () => {
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? Response.json(openAccess) : identityFor("one"),
  );
  const view = await launch();
  try {
    await vi.waitFor(() => expect(fixture.ask).not.toBeNull());
    fixture.ask!({ id: 2, kind: "phone.account", do: "settingsPage", pane: "setup" });
    await vi.waitFor(() => expect(fixture.openURL).toHaveBeenCalledOnce());
    const page = new URL(fixture.openURL.mock.calls[0]![0]);
    expect(page.origin === fixture.session.profile.origin).toBe(true);
    expect(page.pathname + page.search).toBe("/login?next=join&fresh=1");
  } finally { view.unmount(); }
});

it("shows the wall as its first frame when a managed account with no stored verdict is promptly refused", async () => {
  const paths: string[] = [];
  fixture.session = await managedPairing((path) => {
    paths.push(path);
    return path === "/account/access" ? Response.json(refusedAccess) : identityFor("one");
  });
  const view = await launch();
  try {
    expect(paths.filter((path) => path === "/account/access")).toHaveLength(1);
    expect(fixture.paints).toEqual(["wall"]);
    expect(view.el.textContent).toContain("trial_ended");
    expect(storedVerdict("one")).toBe("closed");
  } finally { view.unmount(); }
});

it("keeps a recorded refusal in front of cached mail at launch and reconnect, even without a server answer", async () => {
  vi.useFakeTimers();
  const row = hold<string>();
  fixture.readVerdicts = () => row.promise;
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? new Promise<Response>(() => undefined) : identityFor("one"),
  );
  const view = await launch();
  try {
    expect(fixture.paints).toEqual([]);
    await act(async () => { row.resolve(JSON.stringify({ one: "closed" })); await verdictsSettled(); });
    await advance(3_000);
    expect(fixture.paints).toEqual(["wall"]);
    expect(view.el.textContent).toContain("Account access is paused.");
    fixture.session = await managedPairing((path) =>
      path === "/account/access" ? new Promise<Response>(() => undefined) : identityFor("one"),
    );
    await act(async () => { await fixture.connection!.switchTo("one"); });
    await advance(3_000);
    expect(fixture.paints).not.toContain("mail");
    expect(view.el.textContent).toContain("Account access is paused.");
  } finally { view.unmount(); }
});

it("releases an unknown pairing once at the three-second bound if access never answers", async () => {
  vi.useFakeTimers();
  fixture.session = await managedPairing((path) =>
    path === "/account/access" ? new Promise<Response>(() => undefined) : identityFor("one"),
  );
  const view = await launch();
  try {
    await advance(2_999);
    expect(fixture.paints).toEqual([]);
    await advance(1);
    expect(fixture.paints).toEqual(["mail"]);
    await advance(60_000);
    expect(fixture.paints).toEqual(["mail"]);
  } finally { view.unmount(); }
});

it("uses a fresh open verdict for launch and paints immediately on reconnect without another access read", async () => {
  const paths: string[] = [];
  const answer = (path: string) => {
    paths.push(path);
    return path === "/account/access" ? Response.json(openAccess) : identityFor("one");
  };
  fixture.session = await managedPairing(answer);
  const view = await launch();
  try {
    expect(storedVerdict("one")).toBe("open");
    expect(fixture.paints).toEqual(["mail"]);
    fixture.session = await managedPairing(answer);
    await act(async () => { await fixture.connection!.switchTo("one"); });
    expect(paths.filter((path) => path === "/account/access")).toHaveLength(1);
    expect(view.el.querySelector('[aria-label="Ohbox"]')).not.toBeNull();
  } finally { view.unmount(); }
});

it("hands the page a mail notice's tap while the server is away, and keeps a widget's until the account is known", async () => {
  vi.useFakeTimers();
  recordVerdict("one", "open");
  const mark = "0b9f2c1e-7d4a-4c1b-9e3f-5a6b7c8d9e0f";
  const taps = () => fixture.posted.filter((message) => message.type === "mailWidget");
  fixture.session = await managedPairing(() => { throw new TypeError("Network request failed"); });
  expect(captureWidgetLink(`ohmail://mail-widget/${mark}/notice`)).toBe(true);
  const view = await launch();
  try {
    await advance(50);
    expect(taps()).toEqual([expect.objectContaining({ generation: mark, action: "notice" })]);
    await act(async () => { captureWidgetLink(`ohmail://mail-widget/${mark}/reads`); });
    await advance(60_000);
    expect(taps()).toHaveLength(1);
  } finally { view.unmount(); }
});

it("keeps a mail notice's tap for the next page while the account is being changed", async () => {
  recordVerdict("one", "open");
  recordVerdict("two", "open");
  const mark = "1c8f2c1e-7d4a-4c1b-9e3f-5a6b7c8d9e0f";
  const ended: number[] = [];
  const taps = () => fixture.posted.filter((message) => message.type === "mailWidget");
  const answer = (id: string) => (path: string) =>
    path === "/account/access" ? Response.json(openAccess) : identityFor(id);
  fixture.posted.length = 0;
  const left = fixture.session = await managedPairing(answer("one"));
  const view = await launch();
  try {
    fixture.session = await managedPairing(answer("two"), "two");
    // The moment the old session ends: its page still stands until the next one takes the screen.
    left.lifetime.addEventListener("abort", () => {
      expect(view.el.querySelector('[aria-label="Ohbox"]')).not.toBeNull();
      captureWidgetLink(`ohmail://mail-widget/${mark}/notice`);
      ended.push(taps().length);
    });
    await act(async () => { await fixture.connection!.switchTo("two"); });
    expect(ended).toEqual([0]);
    await vi.waitFor(() => expect(taps()).toHaveLength(1));
  } finally { view.unmount(); }
});

it("waits for a late stored open verdict, then paints without asking the server for access", async () => {
  const row = hold<string>();
  fixture.readVerdicts = () => row.promise;
  const paths: string[] = [];
  fixture.session = await managedPairing((path) => {
    paths.push(path);
    return identityFor("one");
  });
  const view = await launch();
  try {
    expect(fixture.paints).toEqual([]);
    await act(async () => { row.resolve(JSON.stringify({ one: "open" })); await verdictsSettled(); });
    expect(fixture.paints).toEqual(["mail"]);
    expect(paths).not.toContain("/account/access");
  } finally { view.unmount(); }
});

it("paints a self-hosted pairing with no access check", async () => {
  const paths: string[] = [];
  fixture.session = await managedPairing((path) => {
    paths.push(path);
    return identityFor("one");
  }, "one", "selfhost");
  const view = await launch();
  try {
    expect(fixture.paints).toEqual(["mail"]);
    expect(paths).not.toContain("/account/access");
  } finally { view.unmount(); }
});

it("ignores a retired page request's late refusal after another pairing takes over on the same server", async () => {
  const reply = hold<Response>();
  const sent = hold<void>();
  fixture.session = await managedPairing((path) => {
    if (path !== "/mailboxes") return identityFor("one");
    sent.resolve();
    return reply.promise;
  });
  fixture.next = await managedPairing(() => identityFor("two"), "two");
  recordVerdict("one", "open");
  recordVerdict("two", "open");
  const view = await launch();
  try {
    await act(async () => {
      fixture.ask!({ id: 9, kind: "http", path: "/mailboxes", method: "GET", headers: [], body: null });
      await sent.promise;
    });
    await act(async () => { await fixture.connection!.switchTo("two"); });
    await act(async () => { reply.resolve(Response.json({ error: { code: "subscription_required" } }, { status: 402 })); });
    expect(fixture.paints).toEqual(["mail", "mail"]);
    expect(storedVerdict("two")).toBe("open");
  } finally { view.unmount(); }
});

it("ignores a retired pairing's late fresh open verdict while the new pairing's wall stands", async () => {
  const reply = hold<Response>();
  fixture.session = await managedPairing((path) => path === "/account/access" ? reply.promise : identityFor("one"));
  fixture.next = await managedPairing((path) =>
    path === "/account/access" ? Response.json(refusedAccess) : identityFor("two"), "two",
  );
  recordVerdict("one", "open");
  const view = await launch();
  try {
    const reading = readAccess(fixture.session);
    await act(async () => { await fixture.connection!.switchTo("two"); });
    await act(async () => { await readAccess(fixture.next!); });
    expect(fixture.paints.at(-1)).toBe("wall");
    await act(async () => { reply.resolve(Response.json(openAccess)); await reading; });
    expect(fixture.paints.at(-1)).toBe("wall");
    expect(storedVerdict("two")).toBe("closed");
  } finally { view.unmount(); }
});

async function updatingPairing() {
  let updating = true;
  const checks: number[] = [];
  recordVerdict("one", "open");
  fixture.session = await managedPairing((path) => {
    if (path === "/auth/session") checks.push(Date.now());
    return updating
      ? Response.json({ error: { code: "server_updating" } }, { status: 503 })
      : identityFor("one");
  });
  const view = await launch();
  return { view, checks, online: () => { updating = false; } };
}

it("retries a temporary update with backoff in the foreground and returns to mail without leaving", async () => {
  vi.useFakeTimers();
  // Let the identity bind before the page hears that the server is updating.
  let updating = false;
  const checks: number[] = [];
  recordVerdict("one", "open");
  fixture.session = await managedPairing((path) => {
    if (path === "/auth/session") checks.push(Date.now());
    return updating
      ? Response.json({ error: { code: "server_updating" } }, { status: 503 })
      : identityFor("one");
  });
  const view = await launch();
  try {
    updating = true;
    await act(async () => {
      fixture.ask!({ id: 9, kind: "http", path: "/mailboxes", method: "GET", headers: [], body: null });
    });
    expect(view.el.textContent).toContain("being updated");
    await act(async () => { setAppState("background"); });
    await advance(120_000);
    expect(checks).toHaveLength(1);
    // The wait ran out in the background, so the return asks at once, and once only.
    await act(async () => { setAppState("active"); });
    await advance(0);
    expect(checks).toHaveLength(2);
    await advance(3_990);
    expect(checks).toHaveLength(2);
    updating = false;
    await advance(10);
    expect(checks).toHaveLength(3);
    expect(fixture.paints.at(-1)).toBe("mail");
    expect(view.el.textContent).not.toContain("being updated");
  } finally { view.unmount(); }
});

it("lets a person retry a temporary update immediately", async () => {
  vi.useFakeTimers();
  const { view, checks, online } = await updatingPairing();
  try {
    expect(view.el.textContent).toContain("being updated");
    const retry = [...view.el.querySelectorAll("button")].find((button) => button.textContent === "Try again");
    expect(retry).toBeDefined();
    online();
    await act(async () => { retry!.click(); });
    expect(checks).toHaveLength(2);
    expect(fixture.paints.at(-1)).toBe("mail");
  } finally { view.unmount(); }
});

it("checks access again after an update interrupts first paint, and opens the wall before cached mail", async () => {
  vi.useFakeTimers();
  let updating = true;
  fixture.session = await managedPairing((path) => {
    if (path !== "/account/access") return identityFor("one");
    return updating
      ? Response.json({ error: { code: "server_updating" } }, { status: 503 })
      : Response.json(refusedAccess);
  });
  const view = await launch();
  try {
    expect(view.el.textContent).toContain("being updated");
    expect(fixture.paints).toEqual([]);
    updating = false;
    await advance(2_000);
    expect(fixture.paints).toEqual(["wall"]);
  } finally { view.unmount(); }
});

it("aborts a hung update check at its deadline and ignores its late success while another check is running", async () => {
  vi.useFakeTimers();
  const checks: { signal: AbortSignal; reply: ReturnType<typeof hold<Response>> }[] = [];
  let starting = true;
  recordVerdict("one", "open");
  fixture.session = await managedPairing((_path, signal) => {
    if (starting) {
      starting = false;
      return Response.json({ error: { code: "server_updating" } }, { status: 503 });
    }
    if (!signal) throw new Error("Missing identity signal");
    const reply = hold<Response>();
    checks.push({ signal, reply });
    return reply.promise;
  });
  const view = await launch();
  try {
    const retry = [...view.el.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
    await act(async () => { retry.click(); retry.click(); });
    expect(checks).toHaveLength(1);
    await advance(IDENTITY_PROBE_DEADLINE_MS);
    expect(checks[0]!.signal.aborted).toBe(true);

    await act(async () => { retry.click(); });
    expect(checks).toHaveLength(2);
    expect(checks.filter(({ signal }) => !signal.aborted)).toHaveLength(1);
    await act(async () => { checks[0]!.reply.resolve(identityFor("one")); });
    expect(view.el.textContent).toContain("being updated");
    expect(fixture.paints).not.toContain("mail");
    await act(async () => { checks[1]!.reply.resolve(identityFor("one")); });
    expect(fixture.paints.at(-1)).toBe("mail");
  } finally { view.unmount(); }
});

it("keeps a sync refusal ahead of the older access read that delayed first paint", async () => {
  vi.useFakeTimers();
  const access = hold<Response>();
  let refusals = 0;
  fixture.session = await managedPairing((path) => {
    if (path === "/account/access") return access.promise;
    if (path === "/auth/session") return identityFor("one");
    const reason = ++refusals === 1 ? "payment_required" : "suspended";
    return Response.json({ error: { code: "subscription_required", details: { reason } } }, { status: 402 });
  });
  const view = await launch();
  try {
    expect(fixture.paints).toEqual([]);
    await advance(3_000);
    expect(fixture.paints).toEqual(["mail"]);
    await act(async () => {
      fixture.ask!({ id: 9, kind: "http", path: "/sync", method: "GET", headers: [], body: null });
    });
    expect(fixture.paints).toEqual(["mail", "wall"]);
    expect(storedVerdict("one")).toBe("closed");

    await act(async () => { access.resolve(Response.json(openAccess)); });
    expect(fixture.paints).toEqual(["mail", "wall"]);
    expect(storedVerdict("one")).toBe("closed");
    expect(refusalIsStale()).toBe(false);

    await act(async () => { await fixture.session!.send("/sync", { method: "GET" }); });
    expect(refusals).toBe(2);
    expect(accessLock()?.reason).toBe("suspended");
  } finally { view.unmount(); }
});

it("aborts a refresh at the update deadline and waits for it to settle before retrying", async () => {
  vi.useFakeTimers();
  recordVerdict("one", "open");
  const paths: string[] = [];
  const refreshes: { signal: AbortSignal | undefined; attemptId: string; reply: ReturnType<typeof hold<Response>> }[] = [];
  const rotated = {
    accessToken: ["fixture", "renewed", "access"].join("-"),
    refreshToken: ["fixture", "renewed", "refresh"].join("-"),
  };
  fixture.session = await managedPairing((path, signal, init) => {
    paths.push(path);
    if (paths.length === 1) return Response.json({ error: { code: "server_updating" } }, { status: 503 });
    if (path === "/auth/refresh") {
      const reply = hold<Response>();
      const { attemptId } = JSON.parse(String(init?.body)) as { attemptId: string };
      refreshes.push({ signal, attemptId, reply });
      // A transport can still deliver a response after it was canceled.
      return reply.promise;
    }
    const stamp = (init?.headers as Record<string, string> | undefined)?.authorization;
    return stamp === `Bearer ${rotated.accessToken}`
      ? identityFor("one")
      : Response.json({ error: { code: "unauthorized" } }, { status: 401 });
  });
  const view = await launch();
  try {
    const retry = [...view.el.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
    const generation = fixture.session.bearer!.credentialGeneration();
    await act(async () => { retry.click(); });
    expect(paths).toEqual(["/auth/session", "/auth/session", "/auth/refresh"]);
    expect(refreshes).toHaveLength(1);

    await advance(IDENTITY_PROBE_DEADLINE_MS);
    await act(async () => { retry.click(); });
    expect(paths).toHaveLength(3);
    expect(refreshes[0]!.signal?.aborted).toBe(true);

    await act(async () => { refreshes[0]!.reply.resolve(Response.json({ tokens: rotated })); });
    expect(fixture.session.bearer!.credentialGeneration()).toBe(generation);
    expect(view.el.textContent).toContain("being updated");
    expect(refreshes).toHaveLength(2);
    expect(refreshes[1]!.signal?.aborted).toBe(false);
    expect(refreshes[1]!.attemptId).toBe(refreshes[0]!.attemptId);

    await act(async () => { refreshes[1]!.reply.resolve(Response.json({ tokens: rotated })); });
    expect(fixture.paints).toEqual(["mail"]);
    expect(view.el.textContent).not.toContain("being updated");
  } finally { view.unmount(); }
});
