/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { within } from "@testing-library/react";
import { createSourceFile, forEachChild, isIdentifier, isStringLiteralLike, ScriptTarget, type Node } from "typescript";
import { OhmailEngine } from "@ohmail/client-engine";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import type { SyncChange } from "@ohmail/wire";

import { en as messages } from "../../../test/support/web-catalogues.js";
import { SavedProfileSection } from "../../webapp/app/shell/ProfileImportCard";
import { ROSTER, storeWith } from "../../webapp/test/_draft-shell";
import { DesktopFrame, type DesktopFrameProps } from "../src/DesktopFrame";
import { DesktopLocale } from "../src/DesktopLocale";
import { linkSlot } from "../src/link-in";
import { profileImportDoorFor } from "../src/doors.js";
import { profileImportOverBridge, profileImportPath } from "../src/local-profile-import.js";
import type { EngineStatus } from "../src/bridge-fetch.js";

/**
 * "WE FOUND YOUR OHMAIL SETTINGS ON THIS MAILBOX" — in the APP, on both doors.
 *
 * The card shipped in the browser and asked nothing here: `apiConfigured()` is false in every
 * desktop build (the Cloud client is a refusing stub), so the shared hook's own gate withheld
 * the one tier whose whole story is "connect the mailbox and the settings it travelled with are
 * waiting". The engine on this machine has served the three confirm routes all along
 * (`localRoutes` mounts the mailbox group; the sidecar e2e drives them against a real server) —
 * what was missing was only the WIRE from this window to it.
 *
 * ── WHAT MUST BE TRUE ────────────────────────────────────────────────────────────────────────
 *
 *  1. THE TRANSPORT RIDES THE PIPE, addressed root-relative to the engine: one GET for the
 *     question, the confirmation's POST carrying the exact fingerprint shown, the dismissal's
 *     POST carrying the content it dismisses. On the STANDALONE door the engine answers from the
 *     store on this machine; on the HOSTED door it forwards to the account with the bearer —
 *     the same three paths either way, which is why one transport serves both doors.
 *  2. IT IS THE SHARED CARD, not a copy: the same component, the same hook, the same tolerant
 *     reader. A second implementation would be a second definition of what "answered" means.
 *  3. A REFUSAL CARRIES THE ENGINE'S SENTENCE. The 409 for a changed document says "review them
 *     again" — advice the generic retry line does not give — and the transport's rejection
 *     contract is what carries it to the card verbatim.
 *  4. BOTH DOORS GET IT, differently gated: the standalone door unconditionally (the engine is
 *     this install's own), the hosted door only signed in. `profileImportDoorFor` is the rule,
 *     as a pure function a test drives.
 *  5. NOTHING REACHES THE CLOUD CLIENT. `fetch` is booby-trapped below.
 *  6. THE SETTINGS ROW FOR A "NOT NOW" rides the same pipe: its Import and "Save this ohmail's
 *     settings to the mailbox" presses reach the engine's own apply and replace routes.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

(window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia ??= ((query: string) =>
  ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false; },
  })) as never;

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(APP, rel), "utf8");

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
interface Host {
  __TAURI_INTERNALS__?: { invoke: Invoke };
}
const host = globalThis as unknown as Host;

/** One answer, framed exactly as the shell frames one for the bridge. */
function encode(status: number, body: string): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

const MB = { id: "6e0a4c1e-0000-4000-8000-000000000001", address: "sam@example.com" };
const FINGERPRINT = "b".repeat(64);
const NOW = "2026-08-18T12:00:00.000Z";
const noop = () => undefined;
const originalFetch = globalThis.fetch;

interface Asked { method: string; url: string; body: Record<string, unknown> | null }
let asked: Asked[];
/** The fingerprint header each request carried, in order (absent: null). */
let fingerprintHeaders: Array<string | null> = [];
/** When true, the status route answers the bare path as an older engine does: 400, it reads only the query. */
let statusReadsQueryOnly = false;

/** What the engine currently answers the candidate question with. */
let candidate: Record<string, unknown>;
/** When set, the confirmation's POST answers this refusal instead of applying. */
let applyRefusal: { status: number; code: string; message: string } | null;
/** When set, the confirmation's POST answers 202 (handed to the organizer) and status answers this. */
let handedOver: Record<string, unknown> | null = null;

function engineAnswering(): void {
  host.__TAURI_INTERNALS__ = {
    invoke: async (_command, payload) => {
      const p = (payload ?? {}) as { method?: string; url?: string; body?: number[]; headers?: Array<[string, string]> };
      const raw = p.body && p.body.length > 0 ? new TextDecoder().decode(Uint8Array.from(p.body)) : "";
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      const method = (p.method ?? "GET").toUpperCase();
      const url = p.url ?? "";
      if (/^\/mailboxes(?:\?|$)/.test(url)) {
        return encode(200, JSON.stringify({ items: [{ ...ROSTER[0], ...MB }] }));
      }
      if (!url.startsWith(profileImportPath(MB.id))) return encode(404, "{}");
      asked.push({ method, url, body });
      fingerprintHeaders.push((p.headers ?? []).find(([n]) => n.toLowerCase() === "x-ohmail-profile-fingerprint")?.[1] ?? null);
      if (url === profileImportPath(MB.id) && method === "GET") {
        return encode(200, JSON.stringify(candidate));
      }
      if (url === `${profileImportPath(MB.id)}/status` && method === "GET" && statusReadsQueryOnly) {
        return encode(400, JSON.stringify({ error: { code: "validation_failed", message: "fingerprint is required" } }));
      }
      if (url.startsWith(`${profileImportPath(MB.id)}/status`) && method === "GET") {
        return encode(200, JSON.stringify(handedOver ?? { state: "refused", reason: "superseded", message: "none" }));
      }
      if (url === profileImportPath(MB.id) && method === "POST" && handedOver !== null) {
        return encode(202, JSON.stringify({ state: "importing", fingerprint: FINGERPRINT, reason: "slow" }));
      }
      if (url === profileImportPath(MB.id) && method === "POST") {
        if (applyRefusal) {
          return encode(applyRefusal.status, JSON.stringify({
            error: { code: applyRefusal.code, message: applyRefusal.message },
          }));
        }
        return encode(200, JSON.stringify({
          imported: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false },
          skippedRules: 0,
          seq: 7,
        }));
      }
      if (url === `${profileImportPath(MB.id)}/decline` && method === "POST") {
        return encode(200, JSON.stringify({ dismissed: true }));
      }
      if (url === `${profileImportPath(MB.id)}/replace` && method === "POST") {
        return encode(200, JSON.stringify({ replaced: true }));
      }
      return encode(404, JSON.stringify({ error: { code: "not_found", message: "no such route" } }));
    },
  };
}

let hostEl: HTMLDivElement;
let root: Root;

/** Mount the desktop window and answer its bridge and mirror at their transport boundaries. */
async function mountCard(): Promise<(seq: number) => Promise<void>> {
  const marker = (seq: number): SyncChange => ({
    type: "settings", op: "update", id: "settings", seq, updatedAt: NOW, entity: {},
  });
  const store = await storeWith([], []);
  await store.applyChanges([marker(3)]);
  let changes: SyncChange[] = [];
  let cursor = 0;
  const engine = new OhmailEngine({
    store,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: changes, moves: [], deletes: [] },
        cursor: String(++cursor), hasMore: false, serverTime: NOW,
      }),
      fetchBody: async () => ({
        text: "", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null,
      }),
      mutate: async () => ({ changes: [], seq: null }),
      withdrawSend: async () => ({ outcome: "unreachable" }),
    },
  });
  const props: DesktopFrameProps = {
    engine, status: { state: "serving", mode: "local" }, session: "live", sessionRefused: false,
    sealFailed: false, paired: false, hostLabel: null, freshness: null, account: "owner", storage: null,
    mayLinkOut: false, manageOffered: false, withdrawManage: noop, rereadAccess: noop,
    reuseSweeps: [], recheckSweeps: async () => undefined, ai: null, setAi: noop, onStatus: noop,
    openOverlay: noop, takeOver: noop, firstRunOpen: false, firstRun: undefined, takesMailLinks: true,
    scope: "owner", onUnread: noop, liveBody: async () => ({ kind: "refused", reason: "gone" }),
    links: linkSlot(), connection: { read: () => null, subscribe: () => noop },
  };
  window.history.replaceState(null, "", "/#/ohbox");
  hostEl = document.createElement("div");
  document.body.append(hostEl);
  root = createRoot(hostEl);
  await (await import("@ohmail/app/mail")).prepareWriting();
  await act(async () => {
    root.render(
      <DesktopLocale><ThemeProvider><ToastHost><DesktopFrame {...props} /></ToastHost></ThemeProvider></DesktopLocale>,
    );
  });
  for (let turn = 0; turn < 20 && !hostEl.querySelector("section[aria-label]"); turn += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  return async (seq) => {
    changes = [marker(seq)];
    await act(async () => { await engine.syncOnce(); });
    changes = [];
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
}

const card = (): HTMLElement | null => {
  const ui = within(hostEl);
  return ui.queryByRole("region", { name: messages.profileImport.title })
    ?? ui.queryByRole("region", { name: messages.profileImport.doneTitle });
};

const button = (label: string): HTMLButtonElement =>
  within(hostEl).getByRole<HTMLButtonElement>("button", { name: label });

const click = async (el: Element): Promise<void> => {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

beforeEach(() => {
  asked = [];
  fingerprintHeaders = [];
  statusReadsQueryOnly = false;
  applyRefusal = null;
  candidate = {
    state: "found",
    fingerprint: FINGERPRINT,
    updatedAt: "2026-08-10T09:00:00.000Z",
    producer: { kind: "cloud", version: "1" },
    counts: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false },
  };
  engineAnswering();
  /* BOOBY TRAP. Nothing on this path may reach the hosted client: this window's `connect-src`
     admits no address off this machine and the packaged bundle has no API client at all. A fallback to it
     would land here rather than passing quietly. */
  globalThis.fetch = (async () => {
    throw new Error("the desktop window opened a socket — nothing here may reach the network");
  }) as typeof fetch;
});

afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  hostEl?.remove();
  delete host.__TAURI_INTERNALS__;
  globalThis.fetch = originalFetch;
  window.history.replaceState(null, "", "/");
});

describe("the restore card over the bridge", () => {
  /**
   * THE ROUTES, AS LITERALS — the away suite's rule: everything below addresses
   * `profileImportPath`, so these assertions would stay green around a wrong constant. They are
   * the engine's own mounted paths (`packages/api/src/routes/mailboxes.ts`), the same three the
   * hosted client calls, which is what lets ONE transport serve both doors.
   */
  it("addresses the engine's own three routes, spelled exactly", () => {
    expect(profileImportPath(MB.id)).toBe(`/mailboxes/${MB.id}/profile-import`);
    // The id travels URL-encoded — an id is server-minted today, but the path is built from it.
    expect(profileImportPath("a/b")).toBe("/mailboxes/a%2Fb/profile-import");
  });

  it("asks over the pipe and renders the offer from the engine's answer", async () => {
    await mountCard();
    expect(asked).toEqual([{ method: "GET", url: profileImportPath(MB.id), body: null }]);
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain("We found your ohmail settings");
    expect(card()!.textContent).toContain("sam@example.com");
  });

  it("Import sends the exact fingerprint shown, and the confirmation renders the engine's answer", async () => {
    await mountCard();
    await click(button("Import settings"));
    const posts = asked.filter((a) => a.method === "POST");
    expect(posts).toEqual([
      { method: "POST", url: profileImportPath(MB.id), body: { fingerprint: FINGERPRINT } },
    ]);
    expect(card()!.textContent).toContain("Your settings are back");
  });

  it("an offer that replaces the signature on this mailbox says so, and the press carries its receipt to the engine", async () => {
    const receipt = "7".repeat(32);
    candidate = { ...candidate, counts: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false, signature: true, signatureReplaces: receipt } };
    await mountCard();
    expect(card()!.textContent).toContain("your signature, replacing the one on this mailbox now");
    await click(button("Import settings"));
    expect(asked.filter((a) => a.method === "POST")).toEqual([
      { method: "POST", url: profileImportPath(MB.id), body: { fingerprint: FINGERPRINT, signatureReplaces: receipt } },
    ]);
  });

  it("Not now records the durable dismissal, keyed to the content it dismisses", async () => {
    await mountCard();
    await click(button("Not now"));
    const posts = asked.filter((a) => a.method === "POST");
    expect(posts).toEqual([
      { method: "POST", url: `${profileImportPath(MB.id)}/decline`, body: { fingerprint: FINGERPRINT } },
    ]);
    expect(card()).toBeNull();
  });

  it("the engine's 202 is importing, and the status route is asked over the pipe, the fingerprint in a header", async () => {
    handedOver = { state: "importing", fingerprint: FINGERPRINT };
    try {
      expect(await profileImportOverBridge.apply(MB.id, FINGERPRINT))
        .toEqual({ state: "importing", fingerprint: FINGERPRINT, reason: "slow" });
      handedOver = { state: "imported", imported: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false }, skippedRules: 0 };
      expect(await profileImportOverBridge.status(MB.id, FINGERPRINT)).toMatchObject({ state: "imported" });
      expect(asked.at(-1)).toEqual({ method: "GET", url: `${profileImportPath(MB.id)}/status`, body: null });
      expect(fingerprintHeaders.at(-1), "the status read named no fingerprint").toBe(FINGERPRINT);
    } finally {
      handedOver = null;
    }
  });

  it("an older engine that reads only the query (400 validation_failed) is asked once more by query", async () => {
    handedOver = { state: "imported", imported: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false }, skippedRules: 0 };
    statusReadsQueryOnly = true;
    try {
      expect(await profileImportOverBridge.status(MB.id, FINGERPRINT)).toMatchObject({ state: "imported" });
      expect(asked.map((a) => a.url)).toEqual([
        `${profileImportPath(MB.id)}/status`, `${profileImportPath(MB.id)}/status?fingerprint=${FINGERPRINT}`,
      ]);
      expect(fingerprintHeaders).toEqual([FINGERPRINT, null]);
    } finally {
      handedOver = null;
    }
  });

  it("a refused apply puts the ENGINE's sentence on the card — the transport's rejection contract", async () => {
    // The 409 for a changed document. Its sentence is an instruction ("review them again")
    // that the generic retry line does not give; the transport promises its rejections carry
    // the engine's own words, and the shared hook shows an injected transport's message.
    applyRefusal = {
      status: 409, code: "profile_changed",
      message: "The saved settings changed since you looked. Review them again before importing.",
    };
    await mountCard();
    await click(button("Import settings"));
    expect(card()!.textContent).toContain("Review them again before importing.");
    // The decision survives the refusal: the offer and both buttons are still there.
    expect(button("Import settings")).toBeDefined();
    expect(button("Not now")).toBeDefined();
  });
});

describe("the find is asked for on the drain that carries it, over the bridge", () => {
  /**
   * Measured on 0.25.1: this window showed the card 8 min 25 s after the engine found the
   * document. The engine's marker now rings the settings doorbell (`profile.ts#writeMarker`), the
   * shell hands its seq to the shared hook (`settingsDoorbell`), and a move re-asks the engine at
   * once. The unchanged marker is the control. The new marker arrives well before the next timed check.
   */
  it("a rung doorbell asks the engine again at once and the card appears", async () => {
    candidate = { state: "none" };
    const deliverMarker = await mountCard();
    const gets = () => asked.filter((a) => a.method === "GET" && a.url === profileImportPath(MB.id)).length;
    expect(gets()).toBe(1);
    expect(card()).toBeNull();
    candidate = {
      state: "found", fingerprint: FINGERPRINT, updatedAt: "2026-08-10T09:00:00.000Z",
      producer: { kind: "cloud", version: "1" },
      counts: { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false },
    };
    await deliverMarker(3);
    expect(gets(), "an unmoved doorbell asked the engine again").toBe(1);
    await deliverMarker(4);
    expect(gets(), "the ring did not reach the engine").toBe(2);
    expect(card(), "the ring's answer did not reach the card").not.toBeNull();
  });
});

describe("the Settings row for a declined document, over the bridge", () => {
  /** The REAL row over the REAL bridge transport, as `AppShell` renders it in the Mailboxes pane. */
  async function mountRow(): Promise<void> {
    hostEl = document.createElement("div");
    document.body.append(hostEl);
    root = createRoot(hostEl);
    await act(async () => {
      root.render(
        h(IntlProvider, {
          locale: "en", messages, timeZone: "UTC", now: new Date("2026-08-18T12:00:00.000Z"),
          children: h(SavedProfileSection, { mailboxes: [MB], transport: profileImportOverBridge }),
        }),
      );
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }

  beforeEach(() => {
    candidate = { ...candidate, state: "declined" };
  });

  it("a declined document renders with its counts, and Save posts the replace to the engine", async () => {
    await mountRow();
    expect(asked).toEqual([{ method: "GET", url: profileImportPath(MB.id), body: null }]);
    expect(hostEl.textContent).toContain("Settings saved on sam@example.com");
    expect(hostEl.textContent).toContain("2 rules");
    expect(hostEl.textContent).toContain("within a few minutes");
    await click(button("Save this ohmail's settings to the mailbox"));
    expect(asked.filter((a) => a.method === "POST")).toEqual([
      { method: "POST", url: `${profileImportPath(MB.id)}/replace`, body: { fingerprint: FINGERPRINT } },
    ]);
    expect(hostEl.textContent).toContain("This ohmail's settings go to the mailbox within a few minutes.");
  });

  it("Import from the row sends the exact fingerprint to the engine's apply route", async () => {
    await mountRow();
    await click(button("Import settings"));
    expect(asked.filter((a) => a.method === "POST")).toEqual([
      { method: "POST", url: profileImportPath(MB.id), body: { fingerprint: FINGERPRINT } },
    ]);
    expect(hostEl.textContent).toContain("Your settings are back");
  });

  it("an open question is the card's, not the row's: a found document renders no row", async () => {
    candidate = { ...candidate, state: "found" };
    await mountRow();
    expect(hostEl.textContent).toBe("");
  });
});

/** WHICH DOOR MAY ASK — the decision on its own, without a window around it. */
describe("the door that may ask about found settings", () => {
  const serving = (over: Partial<EngineStatus>): EngineStatus => ({
    state: "serving", mailboxId: "mbx-1", credentialState: "ready", ...over,
  });

  it("the STANDALONE door always may — the engine it asks is this install's own", () => {
    expect(profileImportDoorFor(serving({ mode: "local" }), "unknown")).toBe("local");
    // Even without the mailbox password: the resting answer is a marker read, no dial, and a
    // held question the engine cannot re-verify is a 502 the hook already swallows.
    expect(profileImportDoorFor(serving({ mode: "local", credentialState: "absent" }), "out"))
      .toBe("local");
  });

  it("the HOSTED door may when signed in — the engine forwards to the account with the bearer", () => {
    expect(profileImportDoorFor(serving({ mode: "cloud" }), "live")).toBe("cloud");
  });

  /**
   * AND "SIGNED IN" IS THE ENGINE'S LIVE ANSWER, NOT THE LAUNCH FRAME'S. `credentialState` is
   * copied out of the engine's one-shot `ready` frame and never rewritten, so a window that
   * started pre-auth and signed in through its own surface reported `absent` for the rest of the
   * session — and this card, with six settings panes, was withheld from an install whose mail was
   * arriving. Every shape the field can take is asserted here under a live session, because none
   * of them may decide any more.
   */
  it("…and the launch frame's credential word no longer decides it", () => {
    for (const credentialState of ["absent", "unreadable", "unknown", undefined] as const) {
      expect(
        profileImportDoorFor(serving({ mode: "cloud", credentialState }), "live"),
        `a live session with credentialState=${String(credentialState)} lost the card`,
      ).toBe("cloud");
    }
  });

  it("nothing while there is no hosted session, no door, or no answer from the shell", () => {
    expect(profileImportDoorFor(serving({ mode: "cloud" }), "out")).toBeNull();
    expect(profileImportDoorFor(serving({ mode: "cloud" }), "unknown")).toBeNull();
    expect(profileImportDoorFor(serving({ mode: "cloud", credentialState: "ready" }), "out"))
      .toBeNull();
    expect(profileImportDoorFor(serving({ mode: null }), "live")).toBeNull();
    expect(profileImportDoorFor(null, "live")).toBeNull();
  });
});

/**
 * THE WIRING BETWEEN TWO APPLICATIONS, PINNED BY SOURCE — the away suite's argument verbatim:
 * the behaviour is driven above and in the shared client's own suite, but the edge between
 * `DesktopGate` and the shared shell has no single place to render, and deleting it leaves
 * every suite in both applications green.
 */
describe("the wiring, pinned by source", () => {
  const gate = read("src/DesktopGate.tsx");
  /* The shared shell, re-pointed by path (RULING-NEW-SHELL-FIRST D (3)): today's `AppShell.tsx` leaves with the
     switch, and every host now mounts the new shell, `packages/app/src` whole. Its case that read today's call of
     `useProfileImport` moved word for word to `desktop-profile-import-todays-shell.test.tsx`. */
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
  const sharedFiles = [
    ...walk(path.resolve(APP, "../../packages/app/src")),
    path.resolve(APP, "../webapp/app/shell/ProfileImportCard.tsx"),
  ];

  function transportReferences(file: string, source: string): string[] {
    const shared = createSourceFile(file, source, ScriptTarget.Latest);
    const references: string[] = [];
    const visit = (node: Node): void => {
      if ((isIdentifier(node) || isStringLiteralLike(node)) && /bridgeFetch|__TAURI/.test(node.text)) {
        references.push(node.text);
      }
      forEachChild(node, visit);
    };
    visit(shared);
    return references;
  }

  it("the shared files name none of the transport — no bridge, no Tauri, no engine", () => {
    expect(transportReferences("control.ts", "/* bridgeFetch */\n// __TAURI")).toEqual([]);
    expect(transportReferences("control.ts", 'bridgeFetch(); globalThis["__TAURI"];')).toEqual([
      "bridgeFetch", "__TAURI",
    ]);
    expect(transportReferences("control.ts", "globalThis[`__TAURI_INTERNALS__`];")).toEqual([
      "__TAURI_INTERNALS__",
    ]);
    for (const file of sharedFiles) {
      expect(transportReferences(file, fs.readFileSync(file, "utf8")), file).toEqual([]);
    }
    // …and the card is genuinely the shared one, imported rather than reimplemented here.
    expect(fs.existsSync(path.join(APP, "src", "DesktopProfileImport.tsx"))).toBe(false);
    expect(read("src/local-profile-import.ts")).toMatch(/from "\.\/bridge-fetch\.js"/);
  });
});
