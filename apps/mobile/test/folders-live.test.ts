/**
 * FOLDERS, STAGE 1, ON A REAL WIRE — the read-only parity slice (FOLDERS-SPEC.md; the webapp's
 * foundation is the reference): `folder` entities off /sync into the mirror, the consent
 * read/write the Settings toggle rides, and the projection's §16.5 lens that keeps a user
 * folder's mail visible in its folder view.
 *
 * What bites, per surface:
 *  · the LENS IS THE FLAG's — `presentedOf(reader, now, foldersEnabled)` must carry the
 *    consent answer into `consentPartition`, or a dormant sender's read mail (most of what an
 *    archive folder holds) is a History drop and the folder view loses it. Both directions are
 *    measured: off ⇒ dropped, on ⇒ placed at its folder.
 *  · the consent seam holds no origin of its own — `GET /consent` answers the flag,
 *    `PATCH /consent/settings` moves it, a transport failure reads as "could not ask" (null),
 *    never as off.
 *  · the pure tree arithmetic is the webapp's: parents before children, numeric-aware
 *    alphabetical siblings, the opened-set walk, roll-up counts on a collapsed parent.
 */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { ohboxView } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { readFoldersEnabled, writeFoldersEnabled } from "../src/net/consent";
import type { ConnectedSession } from "../src/net/pairing";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};

/** A minimal session for the consent seam: ONE origin, a plain fetch — the seam needs no more. */
function sessionFor(origin: string): ConnectedSession {
  return {
    profile: { origin },
    fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  } as unknown as ConnectedSession;
}

async function bootOn(origin: string) {
  const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error("boot refused");
  await boot.verifyIdentity(); // the app's own sequence: the verdict opens the drain routes
  await boot.engine.start();
  return boot;
}

const F = (id: string, name: string, mailboxId = "mb-1", mailbox = "owner@fake.test"): FolderEntity =>
  ({ id, name, mailboxId, mailbox });


describe("the consent seam — GET /consent and PATCH /consent/settings on the paired origin", () => {
  it("reads the flag, writes it, and renders the SERVER's answer", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    const session = sessionFor(origin);
    // The read carries the signatures map beside the flag (mail 0075) — absent on the wire
    // (a pre-0075 server, this fake's default) reads as the empty map, never as a failure — and
    // the account's appearance face (MONO-PLAN.md §3a), absent on this default wire too,
    // which reads as "no preference" rather than as paper. `mono-face.test.ts` owns that
    // field's own cases; it appears here because the READ's shape is one object.
    // `screening` is the CUTLINE half of the same body (mail 0056/0083) — the phone partitions
    // its mirror with the account's answer rather than the engine's default.
    // `storable` is the second fact the same body carries: whether the answer carries the
    // `foldersEnabledAt` axis AT ALL. This fake serves the managed table's shape, which does —
    // a door built from `localRoutes` removes the field, and `paired-folders-door.test.ts`
    // drives that one against the real stripper.
    const WINDOW = { dormancyDays: 21, baselineAt: null, scope: "window" };
    // `resurfaceTime: null` is "this account has never chosen an hour" (mail 0110), which every
    // reader draws as the product's 09:00 — the whole-object shape is asserted so a field added
    // to this read has to be decided here rather than arriving unnoticed. `autoAct: null` is a
    // server whose answer carries no act axis (this fake's), which draws no switch; `autoSuggestOn`
    // is what that switch needs, off here.

    expect(await readFoldersEnabled(session))
      .toEqual({ on: false, storable: true, screening: WINDOW, signatures: {}, signaturesHtml: {}, signatureSources: {},
        signatureChanges: {}, themeFace: null,
        resurfaceTime: null, autoUnsubscribe: true, autoAct: null, autoSuggestOn: false, seed: null });
    expect(await writeFoldersEnabled(session, true)).toEqual({ on: true });
    expect(fake.foldersOn()).toBe(true);
    expect(await readFoldersEnabled(session))
      .toEqual({ on: true, storable: true, screening: WINDOW, signatures: {}, signaturesHtml: {}, signatureSources: {},
        signatureChanges: {}, themeFace: null,
        resurfaceTime: null, autoUnsubscribe: true, autoAct: null, autoSuggestOn: false, seed: null });
    expect(await writeFoldersEnabled(session, false)).toEqual({ on: false });
    expect(fake.foldersOn()).toBe(false);
    fake.server.close();
  });

  it("the signatures map rides the same read — string values kept, anything malformed dropped", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    const session = sessionFor(origin);
    fake.setSignatures({ "mb-1": "Casey Reeve\nohmail", "mb-2": "" });
    expect((await readFoldersEnabled(session))!.signatures).toEqual({ "mb-1": "Casey Reeve\nohmail", "mb-2": "" });
    // A malformed wire value (a server bug, a proxy mangling) reads as absent — the block
    // must never render from a shape that is not `{ mailboxId: string }`.
    fake.setSignatures(42 as unknown as Record<string, string>);
    expect((await readFoldersEnabled(session))!.signatures).toEqual({});
    fake.setSignatures({ "mb-1": 7 } as unknown as Record<string, string>);
    expect((await readFoldersEnabled(session))!.signatures).toEqual({});
    fake.server.close();
  });

  it("the sent-mail seed rides the same read: never confirmed, confirmed, or a door without it", async () => {
    const fake = mailServer();
    const session = sessionFor(await listen(fake.server));
    fake.setSeedConfirmedAt(null);
    expect((await readFoldersEnabled(session))!.seed).toEqual({ confirmedAt: null });
    fake.setSeedConfirmedAt("2026-10-24T05:00:00.000Z");
    expect((await readFoldersEnabled(session))!.seed).toEqual({ confirmedAt: "2026-10-24T05:00:00.000Z" });
    fake.setSeedConfirmedAt(undefined);
    expect((await readFoldersEnabled(session))!.seed, "an absent field is a door with no seed, not one owed").toBeNull();
    fake.server.close();
  });

  it("could-not-ask is null, never off — and a refused write throws", async () => {
    // A dead port: the read answers null (the caller keeps its last answer), it does not lie "off".
    expect(await readFoldersEnabled(sessionFor("http://127.0.0.1:1"))).toBeNull();
    const fake = mailServer();
    const origin = await listen(fake.server);
    fake.failNext("PATCH", "/consent/settings");
    await expect(writeFoldersEnabled(sessionFor(origin), true)).rejects.toThrow();
    expect(fake.foldersOn()).toBe(false);
    fake.server.close();
  });
});

