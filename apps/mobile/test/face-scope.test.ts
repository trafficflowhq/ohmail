/**
 * "APPLY ON ALL DEVICES" FOR THE APPEARANCE FACE — the wire it travels on, and the two races
 * that decide what the phone shows afterwards.
 *
 * MONO-PLAN.md §3a gives the face two scopes: a DEVICE pin (local, instant, no server) and
 * the ACCOUNT's synced choice, which is one field on the consent row. This file holds the
 * account half end to end:
 *
 *  · **THE WIRE** (`src/net/consent.ts`, against the loopback fake): the write names ONE axis,
 *    the read carries the field back, `paper` and "no preference" stay different answers, a
 *    server too old to store a face reads as "no preference", and a refusal throws rather than
 *    reporting a face nobody stored.
 *  · **THE ECHO** — what the phone shows is what the ACCOUNT holds, never the argument sent. The
 *    fake can accept a write and store nothing (`declineFaceWrites`), which is the only
 *    configuration in which that discipline is observable at all: a server that always stores
 *    what it is told is satisfied identically by a client that echoes itself.
 *  · **THE RACES** (`src/state/face-scope.ts`): a consent read resolving AFTER a press must not
 *    publish the pre-write face, a read that merely OVERLAPS a write is refused whatever it
 *    answers (it may have seen the pre-write row and no client-side stamp can tell), and two
 *    overlapping reads must settle in issue order — the rules `folders-flag.ts` arrived at from
 *    measured defects, applied to a value that has a user act behind it.
 *  · **THE PIN** — released only on a CONFIRMED write, and only the pin the press was made
 *    under; a refusal leaves this device pinned to the face it is showing.
 *
 * MUTATIONS RUN AND RESTORED (each named at its test):
 *  · `applyAll` returning the ARGUMENT instead of `deps.write`'s value → the echo test goes red;
 *  · `applyAll` not bumping the epoch → the user-wins test goes red;
 *  · dropping the unsettled-write barrier → the mid-PATCH read test goes red;
 *  · decrementing `unsettled` on the success path rather than in `finally` → the refusal-lifts-
 *    the-barrier test goes red;
 *  · releasing the pin unconditionally → the newer-choice test goes red;
 *  · `beginRead`'s applier accepting `undefined` → the could-not-ask test goes red;
 *  · `beginRead` dropping the `mine <= appliedSeq` guard → the out-of-order test goes red;
 *  · `clearPin()` moved out of the try (or before the write) → the refusal test goes red;
 *  · `writeThemeFace` sending the whole settings object → the one-axis test goes red.
 */
import { describe, expect, it, vi } from "vitest";
import { readFoldersEnabled, writeThemeFace } from "../src/net/consent";
import type { ConnectedSession } from "../src/net/pairing";
import type { SecureKV } from "../src/state/servers";
import { resolveFace, type FaceName } from "../src/theme/face";
import { listen, mailServer } from "./helpers/mail-server";

/** A minimal session for the consent seam: ONE origin, a plain fetch — the seam needs no more. */
function sessionFor(origin: string): ConnectedSession {
  return {
    profile: { origin },
    fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  } as unknown as ConnectedSession;
}

/** A promise a test settles by hand — the only way to hold a request in the air deliberately. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A scope over recording deps — what was adopted, and which submitted face the release was asked
 * for. `state.pin` models the DEVICE pin the world layer holds, and the release applies that
 * layer's rule (only a pin that still equals the submitted face, or none), so the
 * newer-choice-while-the-PATCH-flew case can be DRIVEN here rather than described.
 */


/** A keystore in memory; a relaunch is a new phone over the same rows. */
function memoryKV(): SecureKV & { rows: Map<string, string> } {
  const rows = new Map<string, string>();
  return {
    rows,
    get: async (key) => rows.get(key) ?? null,
    set: async (key, value) => { rows.set(key, value); },
    remove: async (key) => { rows.delete(key); },
  };
}

/**
 * One phone on the real wire: its pin, the account face it adopted, the account look it keeps
 * for the next launch (wired as `world.tsx` does), and what it shows.
 */

/* ────────────────────────────────────────────────────────────────────────────── the wire */

describe("the face travels on PATCH /consent/settings, one axis, echo back", () => {
  it("writes the face to the account and answers what the ACCOUNT stored", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    const session = sessionFor(origin);

    // Nothing chosen: the field is absent on this fake's default wire, which is a server too old
    // to store a face — and reads as "no preference", never as paper.
    expect((await readFoldersEnabled(session))!.themeFace).toBeNull();

    expect(await writeThemeFace(session, "mono")).toBe("mono");
    expect(fake.themeFace(), "the account row holds it").toBe("ohmarchy");
    // …and it TRAVELS: the next read of the same row carries it back, which is how a face chosen
    // on this phone reaches a laptop and vice versa.
    expect((await readFoldersEnabled(session))!.themeFace).toBe("mono");

    /* `paper` IS STORED, never collapsed to null. The two are different answers — "no
       preference" may be overridden by a later account write, "asked for paper" may not — and
       the service keeps them apart deliberately (`setThemeFace`). */
    expect(await writeThemeFace(session, "paper")).toBe("paper");
    expect(fake.themeFace()).toBe("paper");
    expect((await readFoldersEnabled(session))!.themeFace).toBe("paper");
    fake.server.close();
  });

  it("names ONE axis, so it cannot overwrite a setting it does not own", async () => {
    /* Mutation: send `{ themeFace, foldersEnabled: false }` → this fails, and so would the
       account's real folders flag on any phone that pressed the face control. The route tests
       presence with `in`, which is exactly why one-axis bodies are safe to share a row. */
    const fake = mailServer();
    const origin = await listen(fake.server);
    const session = sessionFor(origin);
    fake.setFoldersEnabledAt(new Date().toISOString());

    await writeThemeFace(session, "mono");

    const patch = [...fake.seen].reverse().find((r) => r.url === "/consent/settings")!;
    expect(patch.method).toBe("PATCH");
    expect(JSON.parse(patch.body)).toEqual({ themeFace: "ohmarchy" });
    // The folders flag the face write shares a row with is untouched.
    expect(fake.foldersOn()).toBe(true);
    fake.server.close();
  });

  it("shows the ACCOUNT's answer even when it disagrees with the press", async () => {
    /* THE DIRECTION THAT MATTERS. The account accepts the request and leaves the row as it was —
       a policy this client cannot see, answered 200, so there is no error to catch. The only
       thing separating "the account adopted mono" from "it did not" is whether the caller
       reads the echo. */
    const fake = mailServer();
    const origin = await listen(fake.server);
    const session = sessionFor(origin);
    fake.declineFaceWrites(true);

    expect(await writeThemeFace(session, "mono")).toBeNull();
    expect(fake.themeFace(), "the account really stored nothing").toBeUndefined();
    fake.server.close();
  });

  it("a refusal throws, and a face this build cannot draw reads as no preference", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    fake.failNext("PATCH", "/consent/settings");
    await expect(writeThemeFace(sessionFor(origin), "mono")).rejects.toThrow();
    expect(fake.themeFace()).toBeUndefined();

    // A value from the future (an account that adopted a face a later build introduced): the
    // read keeps working and reports no preference, rather than throwing the whole answer — the
    // other two fields on it are unaffected by a face nobody here can paint.
    fake.setThemeFace("tokyo-night");
    const ans = (await readFoldersEnabled(sessionFor(origin)))!;
    expect(ans.themeFace).toBeNull();
    expect(ans.signatures).toEqual({});
    fake.server.close();
  });

  it("a dead port is could-not-ask, which is not an answer about the face either", async () => {
    expect(await readFoldersEnabled(sessionFor("http://127.0.0.1:1"))).toBeNull();
  });
});

/* ─────────────────────────────────────────────────────────────────── the scope machine */




