/** @vitest-environment jsdom */
/**
 * THE CALENDAR APP'S START WITH AN ACCOUNT IT KNOWS. Its own copy opens without waiting for the server's word on the
 * account, however long that takes; the word is acted on when it comes: it opens the widgets, or it ends the session
 * where the server has no calendar. A person who is pairing still waits for that word first.
 */
import { act, createElement as h } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "./_rendered-dom";

type Verdict = { kind: "verified" | "unverified" | "calendarUnavailable" };
const scene = vi.hoisted(() => ({
  session: null as unknown,
  drawn: [] as string[],
  calendar: [] as string[],
  accessReads: 0,
  stored: null as null | "open" | "closed",
}));

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  useColorScheme: () => "dark",
  Alert: { alert: () => undefined },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("expo-router", () => ({ Redirect: () => null }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-crypto", () => ({}));
vi.mock("../src/variant-native", async () => ({ APP: (await import("../src/variant")).variantOfAppId("app.ohcal") }));
vi.mock("../src/switch/switch-native", () => ({ switchNative: () => null }));
vi.mock("../src/state/install-marker", () => ({ settleInstallGeneration: async () => ({ kind: "same-install" }) }));
vi.mock("../src/engine/native", () => ({ nativeEngineDeps: () => null }));
vi.mock("../src/shell/shell-stores-native", () => ({ nativeShellStores: () => undefined }));
vi.mock("../src/state/servers-native", () => {
  const profile = () => (scene.session as { profile: unknown }).profile;
  return {
    nativeServerProfiles: () => ({
      active: async () => profile(), list: async () => [profile()], setActive: async () => undefined,
      pendingWipes: async () => [], unresolvedSignOutNotices: async () => [],
    }),
    nativeFamilyDigest: async () => "",
    secureKV: () => ({ get: async () => null, set: async () => undefined }),
  };
});
vi.mock("../src/calendar/calendar-native", () => ({
  refreshWidgetViews: () => undefined, setWidgetAccounts: () => undefined, setWidgetsLocked: () => undefined,
  calendarLifecycle: () => ({
    open: async () => void scene.calendar.push("open"),
    close: async () => (scene.calendar.push("close"), true),
    revoke: async () => (scene.calendar.push("revoke"), true),
  }),
}));
vi.mock("../src/net/pairing", async (original) => ({
  ...await original<typeof import("../src/net/pairing")>(),
  connectShellById: async () => ({ kind: "shell", session: scene.session }),
  pairForShell: async () => ({ kind: "shell", session: scene.session }),
  erasePendingCalendarCopies: async () => false,
  clearUnscopedCalendarCredentials: async () => undefined,
  drainPendingWipes: async () => undefined,
  drainPendingSignOuts: async () => undefined,
  drainPendingWakeDrops: async () => undefined,
}));
vi.mock("../src/net/account", () => ({ readAccess: () => (scene.accessReads++, new Promise(() => undefined)) }));
vi.mock("../src/state/access-verdict", async (original) => ({
  ...await original<typeof import("../src/state/access-verdict")>(), storedVerdict: () => scene.stored,
}));
vi.mock("../src/shell/ShellScreen", () => ({ ShellScreen: () => (scene.drawn.push("calendar"), null) }));
vi.mock("../src/ui/AccountWall", () => ({ AccountWall: () => (scene.drawn.push("wall"), null) }));
vi.mock("../src/ui/UpdateCard", () => ({ UpdateCard: () => null }));
vi.mock("../src/ui/base", () => ({ useTopPad: () => 0 }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: ({ children }: { children: unknown }) => children }));

import Shell from "../app/shell";
import { resetAccessLockForTests } from "../src/net/access-lock";
import { ConnectionProvider, useConnection, type Connection } from "../src/net/connection";
import type { PairAdmission } from "../src/net/pairing";

let conn: Connection;
function Route() {
  conn = useConnection();
  return h(Shell);
}

function knownAccount() {
  let answer!: (verdict: Verdict) => void;
  const word = new Promise<Verdict>((done) => { answer = done; });
  const life = new AbortController();
  scene.session = {
    profile: { id: "row-1", accountId: "account", origin: "https://calendar.example.invalid", flavor: "managed", refreshToken: "cal.fixture" },
    bearer: null, ownerKey: "owner", standalone: false, oldCopy: null,
    verifyIdentity: () => word, boundAccount: () => null, lifetime: life.signal, leave: () => life.abort(),
  };
  return { answer: (kind: Verdict["kind"]) => act(async () => { answer({ kind }); }) };
}
const settle = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });

afterEach(() => {
  scene.drawn.splice(0);
  scene.calendar.splice(0);
  scene.accessReads = 0;
  scene.stored = null;
  resetAccessLockForTests();
});

it("shows this phone's calendar while the server has said nothing, and opens the widgets at its word", async () => {
  const server = knownAccount();
  const view = mount(h(ConnectionProvider, null, h(Route)));
  await settle();
  expect(conn.state.k).toBe("shell");
  expect(scene.drawn).toContain("calendar");
  // A calendar session may not read the account's standing: asking would only hold the first paint.
  expect(scene.accessReads).toBe(0);
  expect(scene.calendar).toEqual([]);
  await server.answer("verified");
  await settle();
  expect(scene.calendar).toEqual(["open"]);
  view.unmount();
});

it("keeps a closed account behind its wall from the first paint", async () => {
  scene.stored = "closed";
  knownAccount();
  const view = mount(h(ConnectionProvider, null, h(Route)));
  await settle();
  expect(scene.drawn).toContain("wall");
  expect(scene.drawn).not.toContain("calendar");
  view.unmount();
});

it("says so once a known server turns out to have no calendar", async () => {
  const server = knownAccount();
  const view = mount(h(ConnectionProvider, null, h(Route)));
  await settle();
  await server.answer("calendarUnavailable");
  await settle();
  expect(conn.state).toMatchObject({ k: "refused", reason: { say: "calendarServerUnavailable" } });
  view.unmount();
});

it("waits for the server's word before a pairing opens", async () => {
  knownAccount();
  const view = mount(h(ConnectionProvider, null, h(Route)));
  await settle();
  const server = knownAccount();
  const paired = conn.pairConfirmed({ origin: "https://calendar.example.invalid" } as PairAdmission, "code");
  await settle();
  expect(conn.state.k).toBe("connecting");
  await server.answer("verified");
  await settle();
  expect(await paired).toEqual({ ok: true });
  expect(conn.state.k).toBe("shell");
  view.unmount();
});
