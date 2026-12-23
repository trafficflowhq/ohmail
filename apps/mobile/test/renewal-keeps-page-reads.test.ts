/**
 * A RENEWED SIGN-IN KEEPS THE PAGE'S READS. The access token lasts minutes, so a phone opened after a while renews it
 * on its first request, and a renewed token is checked against the pairing's account before the page may read under
 * it. The reads that meet that check wait for it and are answered; none fails with a held 503, which the reader showed
 * as a letter whose text and files did not load and Settings as a list that could not load.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MobileEngineDeps } from "../src/engine/boot";
import { REBIND_SPACING_MS, pairForShell, probePairing, shellSessionOf, type PairingEnv } from "../src/net/pairing";
import { ServerProfileStore, type SecureKV } from "../src/state/servers";
import { HttpDoor } from "../src/shell/http-door";
import { listen, pairServer, sqlWorld } from "./helpers/pair-server";

const SCOPE = "p0123456789abcdef0123456789abcdef";

afterEach(() => {
  vi.useRealTimers();
});

function memoryKV(): SecureKV {
  const map = new Map<string, string>();
  return { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), remove: async (k) => void map.delete(k) };
}

/** The account check as the server answers it: after `slow`, unreachable while `failing`, naming `answerAs` when set; `asked` counts. */
interface Checks { failing: boolean; answerAs: string | null; asked: number; slow?: Promise<void> }

async function pairedShell(accountId = "acct-1", checks: Checks = { failing: false, answerAs: null, asked: 0 }) {
  const world = sqlWorld();
  const deps: MobileEngineDeps = {
    openExecutor: (name) => world.open(name), deleteDatabase: world.drop, uuid: () => "00000000-0000-4000-8000-000000000000",
  };
  const env: PairingEnv = { profiles: new ServerProfileStore(memoryKV()), engineDeps: deps };
  const fake = pairServer({ flavor: "managed", sessionRoute: true, accountId: "acct-1" });
  const origin = await listen(fake.server);
  fake.addMessage("m-1", "a letter");
  fake.mintPairToken("tok-1");
  const probed = await probePairing(env, { origin, pin: null });
  if (probed.kind === "refused") throw new Error("probe refused");
  const outcome = await pairForShell(env, { admission: probed.admission, token: "tok-1" });
  if (outcome.kind !== "shell") throw new Error("not a shell session");
  const bearer = outcome.session.bearer!;
  const fetch: typeof bearer.fetch = async (url, init) => {
    if (!String(url).includes("/auth/session")) return bearer.fetch(url, init);
    checks.asked += 1;
    await checks.slow;
    if (checks.failing) throw new TypeError("The phone could not reach the server");
    const answered = await bearer.fetch(url, init);
    return checks.answerAs === null ? answered : Response.json({ user: { accountId: checks.answerAs } });
  };
  const profile = { ...outcome.session.profile, accountId };
  const session = shellSessionOf({ kind: "paired", profile, bearer, fetch, apiBase: null });
  const door = new HttpDoor({ live: () => ({ session, scope: SCOPE }), ready: () => true });
  return { fake, session, door };
}

const read = (path: string) => ({ scope: SCOPE, method: "GET" as const, path, headers: [], body: null });
const statusOf = (answer: Awaited<ReturnType<HttpDoor["request"]>>) => "status" in answer ? answer.status : answer.refused;

describe("the first check of a start, while the page is open already", () => {
  it.each([
    ["sends the settings' read and a change once the server names the account", false],
    ["holds them no longer than the check itself where the server does not answer", true],
  ])("%s", async (_name, failing) => {
    let answer = () => {};
    const checks: Checks = { failing, answerAs: null, asked: 0, slow: new Promise((done) => { answer = done; }) };
    const { fake, session, door } = await pairedShell("acct-1", checks);
    try {
      const first = session.verifyIdentity();
      const signal = new AbortController().signal;
      let ended = 0;
      const asked = [read("/calendar/settings"), { ...read("/calendar/settings"), method: "PATCH" as const }]
        .map((ask) => door.request(ask, signal).finally(() => { ended += 1; }));
      await new Promise((done) => setTimeout(done, 20));
      expect(ended, "nothing is refused while the check runs").toBe(0);
      answer();
      await first;
      const held = (await Promise.all(asked)).map((got) => statusOf(got) === 503);
      expect(held).toEqual([failing, failing]);
      expect(checks.asked).toBe(1);
      expect(fake.seen.filter((r) => r.url === "/calendar/settings").map((r) => r.method).sort())
        .toEqual(failing ? [] : ["GET", "PATCH"]);
    } finally {
      fake.server.close();
    }
  });
});

describe("a renewed sign-in on a paired phone", () => {
  it("answers the reads that meet the renewal instead of holding them", async () => {
    const { fake, session, door } = await pairedShell();
    try {
      expect((await session.verifyIdentity()).kind).toBe("verified");
      const signal = new AbortController().signal;
      expect(statusOf(await door.request(read("/sync?since=0"), signal))).toBe(200);

      fake.expireAccess();
      const answers = await Promise.all(
        ["/sync?since=0", "/sync/snapshot", "/sync?since=0&limit=1"].map((path) => door.request(read(path), signal)),
      );
      expect(answers.map(statusOf)).toEqual([200, 200, 200]);
      expect(session.boundAccount()).toBe("acct-1");
      // The renewal was checked once, by the account route, before any read went out under it.
      const after = fake.seen.map((r) => r.url.split("?")[0]);
      expect(after.filter((p) => p === "/auth/refresh")).toHaveLength(1);
      expect(after.lastIndexOf("/auth/session")).toBeLessThan(after.lastIndexOf("/sync"));
    } finally {
      fake.server.close();
    }
  });

  it("asks again when the check after a renewal could not answer, spaced out across reads", async () => {
    const checks: Checks = { failing: false, answerAs: null, asked: 0 };
    const { fake, session, door } = await pairedShell("acct-1", checks);
    try {
      expect((await session.verifyIdentity()).kind).toBe("verified");
      fake.expireAccess();
      // Native renews on its own request; the check after it cannot reach the server.
      expect((await session.bearer!.fetch(`${session.profile.origin}/sync?since=0`)).status).toBe(200);
      expect(session.boundAccount()).toBeNull();
      checks.failing = true;
      const before = checks.asked;
      const signal = new AbortController().signal;
      for (let i = 0; i < 10; i += 1) expect(statusOf(await door.request(read("/sync?since=0"), signal))).toBe(503);
      expect(checks.asked - before, "ten reads, one check").toBe(1);
      expect(session.boundAccount()).toBeNull();
      // Past the spacing the next read asks again, rather than staying held until the token is renewed once more.
      checks.failing = false;
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + REBIND_SPACING_MS });
      expect(statusOf(await door.request(read("/sync?since=0"), signal))).toBe(200);
      expect(session.boundAccount()).toBe("acct-1");
    } finally {
      fake.server.close();
    }
  });

  it("keeps saying a renewal answered for another account once a read found it", async () => {
    const checks: Checks = { failing: false, answerAs: null, asked: 0 };
    const { fake, session, door } = await pairedShell("acct-1", checks);
    try {
      expect((await session.verifyIdentity()).kind).toBe("verified");
      const lapsed = fake.seen.at(-1)!.auth;
      fake.expireAccess();
      checks.answerAs = "acct-2";
      const before = fake.seen.length;
      expect(statusOf(await door.request(read("/sync?since=0"), new AbortController().signal))).not.toBe(200);
      // Only the lapsed token's refused ask reached the server: nothing was read under the renewed one.
      const reads = fake.seen.slice(before).filter((r) => r.url.startsWith("/sync"));
      expect(reads.map((r) => r.auth)).toEqual([lapsed]);
      expect(session.lifetime.aborted).toBe(true);
      // Whoever asks next (the connection layer, for the refusal it shows) hears the mismatch, not "unverified".
      expect((await session.verifyIdentity()).kind).toBe("mismatch");
    } finally {
      fake.server.close();
    }
  });

  it("still reads nothing when the renewed sign-in belongs to another account", async () => {
    const { fake, session, door } = await pairedShell("acct-2");
    try {
      expect((await session.verifyIdentity()).kind).toBe("mismatch");
      fake.expireAccess();
      const before = fake.seen.length;
      const answer = await door.request(read("/sync?since=0"), new AbortController().signal);
      expect(statusOf(answer)).toBe(503);
      expect(fake.seen.slice(before).map((r) => r.url.split("?")[0])).not.toContain("/sync");
    } finally {
      fake.server.close();
    }
  });
});
