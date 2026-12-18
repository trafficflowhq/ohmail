import { describe, expect, it, vi } from "vitest";
import type { ApiDeps } from "@trafficflow/api";
import { makeDispatch } from "../src/handler.js";
import { loadSettings, type IngressPolicy } from "../src/settings.js";
import { MANAGED_ENV, PROCESS_DOOR } from "./_envs.js";

/**
 * The listener's budgets measured against real use: a first sync over many mailboxes, an office
 * behind one address, the return from a provider's sign-in. Every request reaches an empty route
 * table (404) unless the ingress refuses it first (429).
 */
function dispatcher(policy: IngressPolicy | undefined) {
  const dispatch = makeDispatch({
    routes: [], bodyMaxBytes: 1024, closeUndrained: true, logger: { error() {}, warn() {} },
    buildDeps: () => ({}) as ApiDeps,
    ingress: policy,
  });
  return async (path: string, address: string, credential?: string, cookie?: string): Promise<number> => {
    const headers: Record<string, string> = {};
    if (credential !== undefined) headers.authorization = `Bearer ${credential}`;
    if (cookie !== undefined) headers.cookie = cookie;
    return (await dispatch(new Request(`http://localhost${path}`, { headers }), address)).status;
  };
}

const builtIn = (): IngressPolicy => loadSettings(MANAGED_ENV, PROCESS_DOOR).network.ingress!;

async function statuses(n: number, ask: (i: number) => Promise<number>): Promise<Map<number, number>> {
  const seen = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const status = await ask(i);
    seen.set(status, (seen.get(status) ?? 0) + 1);
  }
  return seen;
}

describe("the built-in budgets carry real use", () => {
  it("one person's first sync over thirty mailboxes, with images and attachments, meets no refusal", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(builtIn());
      const seen = new Map<number, number>();
      const add = (s: number) => seen.set(s, (seen.get(s) ?? 0) + 1);
      // A backlog drain pages /sync back to back; snapshot pages, images and attachment bytes ride the same minute.
      for (let i = 0; i < 300; i++) add(await read("/api/sync", "192.0.2.20", "person-token"));
      for (let i = 0; i < 30; i++) add(await read("/sync/snapshot", "192.0.2.20", "person-token"));
      for (let i = 0; i < 120; i++) add(await read("/img", "192.0.2.20", "person-token"));
      for (let i = 0; i < 60; i++) add(await read(`/attachments/a${i}`, "192.0.2.20", "person-token"));
      for (let i = 0; i < 500; i++) add(await read("/mailboxes", "192.0.2.20", "person-token"));
      expect(seen.get(429) ?? 0).toBe(0);
    } finally {
      now.mockRestore();
    }
  });

  it("thirty people onboarding behind one office address meet no refusal", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(builtIn());
      const seen = await statuses(30 * 50, (i) => read("/sync", "198.51.100.7", `person-${i % 30}`));
      const ordinary = await statuses(30 * 80, (i) => read("/mailboxes", "198.51.100.7", undefined, `__Host-tf_session=person-${i % 30}`));
      expect(seen.get(429) ?? 0).toBe(0);
      expect(ordinary.get(429) ?? 0).toBe(0);
    } finally {
      now.mockRestore();
    }
  });
});

describe("one credential is bounded under its address", () => {
  const policy: IngressPolicy = {
    id: "fixture", windowSeconds: 60, signIn: 2, session: 3, oauthReturn: 2, ordinary: 20, expensive: 10, health: 2,
    credentialOrdinary: 4, credentialExpensive: 3,
  };

  it("a runaway client is refused while another person at the same address is not", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(policy);
      for (let i = 0; i < 3; i++) expect(await read("/sync", "192.0.2.30", "runaway")).toBe(404);
      expect(await read("/sync", "192.0.2.30", "runaway")).toBe(429);
      // Only the browser session shares the bearer budget. The old spelling is anonymous.
      expect(await read("/sync", "192.0.2.30", undefined, "__Host-tf_session=runaway")).toBe(429);
      expect(await read("/sync", "192.0.2.30", undefined, "tf_session=runaway")).toBe(404);
      expect(await read("/sync", "192.0.2.30", "someone-else")).toBe(404);
      for (let i = 0; i < 4; i++) expect(await read("/mailboxes", "192.0.2.30", "runaway")).toBe(404);
      expect(await read("/mailboxes", "192.0.2.30", "runaway")).toBe(429);
    } finally {
      now.mockRestore();
    }
  });

  it("the address budget still bounds many credentials from one address", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(policy);
      const seen = await statuses(15, (i) => read("/sync", "192.0.2.31", `fresh-${i}`));
      expect(seen.get(404)).toBe(10);
      expect(seen.get(429)).toBe(5);
    } finally {
      now.mockRestore();
    }
  });

  it("a request the address refused spends no credential budget", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher({ ...policy, expensive: 1 });
      expect(await read("/sync", "192.0.2.32", "shared")).toBe(404);
      expect(await read("/sync", "192.0.2.32", "shared")).toBe(429);
      expect(await read("/sync", "192.0.2.32", "shared")).toBe(429);
      // Another address: the credential spent one of its three, not three.
      expect(await read("/sync", "192.0.2.33", "shared")).toBe(404);
      expect(await read("/sync", "192.0.2.34", "shared")).toBe(404);
      expect(await read("/sync", "192.0.2.35", "shared")).toBe(429);
    } finally {
      now.mockRestore();
    }
  });
});

describe("a return from a provider's sign-in and a session's upkeep never meet the generic budgets", () => {
  const policy: IngressPolicy = {
    id: "fixture", windowSeconds: 60, signIn: 2, session: 3, oauthReturn: 2, ordinary: 2, expensive: 2, health: 2,
    credentialOrdinary: 2, credentialExpensive: 2,
  };
  const returns = [
    "/mail/oauth/google/callback", "/api/mail/oauth/google/complete",
    "/mailboxes/oauth/microsoft/callback", "/mailboxes/oauth/microsoft/complete",
  ];

  it.each(returns)("%s answers after the address spent every other budget", async (path) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(policy);
      for (const spent of ["/sync", "/mailboxes", "/auth/login", "/mail/oauth/google/start"]) {
        for (let i = 0; i < 3; i++) await read(spent, "192.0.2.40");
        expect(await read(spent, "192.0.2.40")).toBe(429);
      }
      expect(await read(path, "192.0.2.40")).toBe(404);
      expect(await read(path, "192.0.2.40")).toBe(404);
      // Its own budget still bounds a flood of them.
      expect(await read(path, "192.0.2.40")).toBe(429);
    } finally {
      now.mockRestore();
    }
  });

  it("renewing a session answers after the address spent the sign-in doors' budget", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher(policy);
      for (let i = 0; i < 2; i++) expect(await read("/auth/login", "192.0.2.41")).toBe(404);
      expect(await read("/auth/login", "192.0.2.41")).toBe(429);
      expect(await read("/auth/refresh", "192.0.2.41")).toBe(404);
      expect(await read("/auth/session", "192.0.2.41")).toBe(404);
      expect(await read("/api/auth/logout", "192.0.2.41")).toBe(404);
      expect(await read("/auth/refresh", "192.0.2.41")).toBe(429);
      // A sign-in door that only starts with the same words is still a sign-in door.
      expect(await read("/auth/sessionx", "192.0.2.41")).toBe(429);
    } finally {
      now.mockRestore();
    }
  });
});

describe("the identity table", () => {
  it("a full credential table falls back to the address budget instead of refusing newcomers", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    try {
      const read = dispatcher({
        id: "fixture", windowSeconds: 60, signIn: 2, session: 2, oauthReturn: 2, ordinary: 100_000, expensive: 100_000,
        health: 2, credentialOrdinary: 5, credentialExpensive: 5,
      });
      const seen = await statuses(20_000, (i) => read("/mailboxes", "192.0.2.50", `flood-${i}`));
      expect(seen.get(429) ?? 0).toBe(0);
      expect(await read("/mailboxes", "192.0.2.50", "late-arrival")).toBe(404);
    } finally {
      now.mockRestore();
    }
  });
});

it("charges a start against the snapshot budget and refuses it without a validator", async () => {
  const dispatch = makeDispatch({
    bootstrap: true,
    routes: [], bodyMaxBytes: 1024, closeUndrained: true, logger: { error() {}, warn() {} },
    buildDeps: () => ({}) as ApiDeps, ingress: { ...builtIn(), expensive: 1 },
  });
  const read = (path: string) => dispatch(new Request("https://fixture.invalid" + path), "192.0.2.39");
  expect((await read("/sync/snapshot")).status).toBe(404);
  const res = await read("/bootstrap?v=1");
  expect(res.status).toBe(429);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.has("etag")).toBe(false);
});

it("charges the unserved path as ordinary", async () => {
  const dispatch = makeDispatch({
    routes: [], bodyMaxBytes: 1024, closeUndrained: true, logger: { error() {}, warn() {} },
    buildDeps: () => ({}) as ApiDeps, ingress: { ...builtIn(), expensive: 1 },
  });
  const read = (path: string) => dispatch(new Request("https://fixture.invalid" + path), "192.0.2.39");
  expect((await read("/sync/snapshot")).status).toBe(404);
  expect((await read("/bootstrap?v=1")).status).toBe(404);
});
