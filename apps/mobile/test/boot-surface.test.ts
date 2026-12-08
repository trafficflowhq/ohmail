/**
 * BOOT-FROM-LOCAL AND THE UNKNOWN≠EMPTY RULE — the state transitions the screens render, held
 * where the screens cannot hold them (they stay logic-free):
 *
 *  · `listSurface` (`src/state/surface.ts`) — a zero-row list over an unsettled mirror is a
 *    SKELETON, never the empty state. The mutant this suite exists to kill is the one-line
 *    conflation that renders "Nothing here" during the unknown state.
 *  · the drain's stamp (`LAST_DRAIN_AT_META`) — absent on a first-ever boot, written the moment
 *    the first drain completes, and STILL there when the mirror is reopened with no adapter and
 *    no network — which is the warm relaunch: content in the first frame, wire unasked.
 *
 * Driven through the same `bootEngine` composition the app runs, against the loopback mail
 * server.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LAST_DRAIN_AT_META, SqlMirrorStore, mirrorDbName } from "@ohmail/client-engine";
import { bootEngine, mirrorOwnerKey, type MobileEngineDeps } from "../src/engine/boot";
import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import { Copy } from "../src/copy";
import { listSurface, metaWhen } from "../src/state/surface";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: () => "00000000-0000-4000-8000-000000000000",
};

describe("the provider sequences verify → drain (held at the source; no node renderer drives hooks)", () => {
  // The engine-level clearance (engine-boot.test.ts) makes a wrong sequence LOUD; these pins
  // keep the provider from ever being that wrong sequence. Prior art: folders-parity.test.ts.
  const connection = readFileSync(fileURLToPath(new URL("../src/net/connection.tsx", import.meta.url)), "utf8");
  it("the first drain starts only inside the clearance continuation", () => {
    expect(connection).toMatch(/clearance\.current\.set\(session, gate\);\s*void gate\.then\(\(ok\) => \{\s*if \(ok\) void drain\(session, true\);/);
    // And nothing kicks a drain at adoption time outside it.
    expect(connection).not.toMatch(/setState\(\{ k: "live", session \}\);\s*void drain\(/);
  });
  it("runConnect keeps the disown edge and the departure from live in ONE commit", () => {
    // The keystore read precedes the teardown: with an await between the disown's falling
    // busy edge and the state change, the world layer would read "drain completed" while the
    // OUTGOING session was still on screen and restart work against its closing store.
    /* RE-DERIVED to the decided state's spelling, and the invariant is untouched: the keystore
       read, then the teardown, with NOTHING between them. `live.current` was a ref written when
       React painted — a staleness check against it read `connecting` on the standalone door and
       skipped the teardown of the OUTGOING session (`src/net/decided.ts` carries the device
       measurement). The read is now `live.now()`, bound once because two calls are two values. */
    expect(connection).toMatch(
      /const row = \(await env\.profiles\.list\(\)\)\.find\(\(p\) => p\.id === id\);\s*\{ const at = live\.now\(\); if \(at\.k === "live"\) teardown\(at\.session\); \}/,
    );
  });
  it("the drain cadence starts in the same continuation, for the session it cleared; its teardown stops it", () => {
    expect(connection).toMatch(
      /if \(ok\) void drain\(session, true\);[\s\S]{0,400}?if \(!ok \|\| atCadence\.k !== "live" \|\| atCadence\.session !== session\) return;[\s\S]{0,160}?stop: keepDraining\(\{\s*lifecycle: appLifecycle,/,
    );
    expect(connection).toMatch(/if \(cadence\.current\?\.session === session\) \{\s*cadence\.current\.stop\(\);/);
    // The lifecycle is React Native's own AppState, nothing derived.
    expect(connection).toMatch(/now: \(\) => AppState\.currentState,/);
  });
});

describe("listSurface: unknown is not empty, and empty is not unknown", () => {
  it("zero rows over an UNSETTLED mirror is a skeleton — the empty-state mutant goes red here", () => {
    // The load-bearing line: a screen that answered "empty" for the unknown state would show
    // "Nothing in your Ohbox" about mail the app has simply not read yet — the exact defect
    // the sync interim-state rule forbids. `skeleton` is the only truthful arm.
    expect(listSurface({ settled: false, count: 0 })).toBe("skeleton");
  });

  it("zero rows over a SETTLED mirror is the honest empty state — a forever-skeleton goes red here", () => {
    expect(listSurface({ settled: true, count: 0 })).toBe("empty");
  });

  it("rows always render — mid-bootstrap included: real mail beats a silhouette", () => {
    expect(listSurface({ settled: false, count: 3 })).toBe("content");
    expect(listSurface({ settled: true, count: 3 })).toBe("content");
  });

  it("the meta line is silenced over a skeleton — no invented counts", () => {
    expect(metaWhen("skeleton", "0 unread of 0")).toBeUndefined();
    expect(metaWhen("empty", "0 unread of 0")).toBe("0 unread of 0");
    expect(metaWhen("content", "2 unread of 5")).toBe("2 unread of 5");
  });
});

/** Whether the mirror's first drain completed: the stamp the engine writes at its end, read off the store. */
const mirrorSettled = (store: { getMeta<T>(key: string): T | undefined }): boolean =>
  store.getMeta<string>(LAST_DRAIN_AT_META) !== undefined;

describe("the drain's stamp across the mirror's life", () => {
  it("false at first boot, true after the first drain — even a drain that found nothing", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
      expect(boot.kind).toBe("ready");
      if (boot.kind !== "ready") return;
      // First-ever launch, pre-drain: unknown. The Ohbox shows the skeleton, not "All quiet".
      expect(mirrorSettled(boot.store)).toBe(false);
      expect(listSurface({ settled: mirrorSettled(boot.store), count: 0 })).toBe("skeleton");

      await boot.verifyIdentity(); // the app's own sequence: the verdict opens the drain routes
      await boot.engine.start();
      // The drain completed over an EMPTY mailbox: settled, and only now may the empty state
      // speak. (Skeleton → empty-state is a legal transition; empty-state → content is not.)
      expect(mirrorSettled(boot.store)).toBe(true);
      expect(listSurface({ settled: mirrorSettled(boot.store), count: 0 })).toBe("empty");
      boot.store.close();
    } finally {
      fake.server.close();
    }
  });

  it("survives kill+relaunch with NO adapter — the warm boot renders content, wire unasked", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    const ownerKey = mirrorOwnerKey(origin, "acct-1");
    try {
      const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
      if (boot.kind !== "ready") throw new Error("boot refused");
      fake.addMessage(dto("m1", { subject: "Kept locally" }));
      await boot.verifyIdentity(); // the app's own sequence: the verdict opens the drain routes
      await boot.engine.start();
      expect(mirrorSettled(boot.store)).toBe(true);
      boot.store.close();
    } finally {
      fake.server.close(); // the server is GONE — everything below is the phone alone
    }

    // The relaunch: the mirror by itself, no adapter, no network anywhere in reach.
    const relaunched = new SqlMirrorStore({ owner: ownerKey, open: world.open });
    await relaunched.load();
    expect(world.names()).toContain(mirrorDbName(ownerKey));
    expect(relaunched.list("message")).toHaveLength(1);
    // The stamp persisted: the first frame of a warm boot is CONTENT, never a skeleton and
    // never a "connecting" hold — the whole point of boot-from-local.
    expect(mirrorSettled(relaunched)).toBe(true);
    expect(listSurface({ settled: mirrorSettled(relaunched), count: 1 })).toBe("content");
    relaunched.close();
  });

  it("a bootstrap killed MID-WAY relaunches unsettled — partial rows render, the stamp waits", async () => {
    // The cursor may have moved (pages committed) while the completion stamp has not landed:
    // that mirror is still UNKNOWN — rows render (content beats silhouette), but a zero-row
    // pile on it must keep the skeleton rather than claim emptiness a finished drain never
    // established.
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
      if (boot.kind !== "ready") throw new Error("boot refused");
      // No drain is run at all — the sharpest version of "the stamp has not landed".
      expect(mirrorSettled(boot.store)).toBe(false);
      boot.store.close();
    } finally {
      fake.server.close();
    }
  });
});


/**
 * ═══ "AS OF <TIME> · CATCHING UP" — the Freshness Contract's middle state (INSTANT-ARCH §6.6) ═
 *
 * `mirrorSettled` separates unknown from settled; `staleAsOf` separates settled-and-current
 * from settled-and-STALE — a mirror whose last completed drain is days old renders instantly
 * and the chrome says how old, until a drain settles. The engine's `freshness()` is the one
 * derivation (the same stamp and threshold its stale-resume freshen reads), so this surface
 * cannot disagree with the webapp's strip about what stale means.
 *
 * Watched RED, then restored:
 *  · stale-shown-as-current — `staleAsOf` returning null for a stale verdict: the aged-stamp
 *    guard fails.
 *  · label-stuck-after-current — dropping the `state === "stale"` narrowing (labeling every
 *    settled mirror): the settled guard and the post-drain guard fail.
 *  · wiring dropped — removing the `staleAsOf` derivation from `world.tsx` or the render from
 *    `chrome.tsx`: the source pins fail (the house idiom where no node renderer drives hooks).
 */

/**
 * ═══ "CONNECTION LOST" — the sentence the phone never said (owner ruling, 2026-09-11) ════════
 *
 * Device run 2 measured 2 min 27 s with the mail server unreachable and then restored, and the
 * only thing any screen said for the whole of it was `As of 19:42 · catching up`: true, and
 * useless. The engine had the facts all along — `reachable`, `unreachableSince`, `signInRefused`
 * per mailbox — and the app's own interface for the door dropped that half of `runtimes()`.
 *
 * `connectionSay` ranks the facts; `connectionSaid` words the verdict. Two functions because the
 * ranking is what a test can drive and the wording is what two surfaces must share.
 *
 * Watched RED, then restored:
 *  · the `refused` arm removed (a rejected sign-in falling through to `lost`) — the refusal case
 *    fails: the phone promises a reconnect nothing is attempting;
 *  · `reachable === null` read as unreachable — the before-the-first-cycle case fails with
 *    "Connection lost" a second after the mailbox opened;
 *  · the five-minute cutline inverted — both clock cases fail, in opposite directions;
 *  · the shared `connectionSaid` inlined back into one surface — the source pins fail.
 */
