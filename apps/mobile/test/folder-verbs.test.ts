/**
 * THE FOLDER VERBS ON A REAL WIRE — stage 2 (FOLDERS-SPEC.md §18) through the same
 * `bootEngine` composition the app runs, against the loopback mail server: the world layer's
 * `folderCreate` / `folderRename` / `folderDelete` / `folderDismiss` arms dispatching the
 * engine's own `folder_*` mutations, plus the one read beside them (`GET /folders/:id/summary`).
 *
 * What bites, per verb (the family's optimism model — pending MARKERS, never pretended
 * completion):
 *  · CREATE posts `{mailboxId, name}`; the mirror's row wears `op:{kind:"create"}` and the
 *    server's echo replaces the client-local id in the same breath (two ids never coexist);
 *  · RENAME patches the new FULL path; `name` stays the MAILBOX's truth while `op.to` carries
 *    the commanded target — every join keeps running on `name`;
 *  · DELETE ghosts the row (`op:{kind:"delete"}`) rather than dropping it — the failure's
 *    honest sentence needs a row to stand on;
 *  · a REFUSED command rolls back whole and speaks the ONE failure sentence; success says
 *    nothing (the pending row is the feedback) — `folder-verbs.ts`'s `speakIfRolledBack`;
 *  · DISMISS on a failed create takes the never-created row with it;
 *  · the summary read answers the server's counts, and `null` — never a guess — when the
 *    route refuses or the wire is dead (the confirm's uncounted sentence).
 */
import type { FolderEntity } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { readFolderSummary } from "../src/net/folder-ops";
import type { ConnectedSession } from "../src/net/pairing";
import { Copy } from "../src/copy";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";
import { arrived, CASE_MS } from "./helpers/arrived";

const world = sqlWorld();
const uuid = (() => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
})();
const deps: MobileEngineDeps = { openExecutor: world.open, deleteDatabase: world.drop, uuid };

/** A minimal session for the summary seam: ONE origin, a plain fetch — the seam needs no more. */
function sessionFor(origin: string): ConnectedSession {
  return {
    profile: { origin },
    fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  } as unknown as ConnectedSession;
}


const wire = (fake: ReturnType<typeof mailServer>, method: string, path: string) =>
  fake.seen.filter((r) => r.method === method && r.url === path);

const foldersOf = (engine: { read(): { list<T>(t: string): T[] } }): FolderEntity[] =>
  engine.read().list<FolderEntity>("folder");





describe("the summary read — server-truth counts or an honest null", () => {
  it("answers the server's counts; a 404 and a dead wire both answer null", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    fake.addFolder("fld-1", "Projects");
    // The default is the 404 path — the uncounted sentence's cue.
    expect(await readFolderSummary(sessionFor(origin), "fld-1")).toBeNull();
    fake.setSummary({ folders: 3, messages: 41 });
    expect(await readFolderSummary(sessionFor(origin), "fld-1")).toEqual({ folders: 3, messages: 41 });
    expect(await readFolderSummary(sessionFor("http://127.0.0.1:1"), "fld-1")).toBeNull();
    fake.server.close();
  });

  it("a server that accepts and never answers is the uncounted answer, not a hang", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    fake.addFolder("fld-1", "Projects");
    fake.setSummary({ folders: 1, messages: 5 });
    fake.hangNext("GET", "/folders/fld-1/summary");
    // The deadline decides (test seam narrows it): the confirm's "Counting…" must not stand
    // forever with the Delete row withheld — a timeout IS "could not count". On a fake clock:
    // the request is on the wire, open one tick short of the deadline, answered at it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const started = Date.now();
      let settled = false;
      const counted = readFolderSummary(sessionFor(origin), "fld-1", 300).finally(() => { settled = true; });
      while (wire(fake, "GET", "/folders/fld-1/summary").length === 0) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(299);
      expect(settled, "the count gave up before its deadline").toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await counted).toBeNull();
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      vi.useRealTimers();
    }
    fake.server.close();
    fake.server.closeAllConnections?.();
  });

  it("the deadline covers the WHOLE bearer promise — a stalled token refresh cannot outlive it", async () => {
    // `BearerManagerRN.fetch` can spend its life awaiting a token rotation whose refresh
    // request carries no abort signal (codex round 2) — modeled here as a bearer promise that
    // never settles at all. The race, not the signal, is what keeps the promise.
    const hungBearer = {
      profile: { origin: "http://127.0.0.1:9" },
      fetch: () => new Promise<Response>(() => undefined),
    } as unknown as ConnectedSession;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const started = Date.now();
      let settled = false;
      const counted = readFolderSummary(hungBearer, "fld-1", 300).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(299);
      expect(settled, "the count gave up before its deadline").toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await counted).toBeNull();
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      vi.useRealTimers();
    }
  });
});

