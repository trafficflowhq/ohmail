/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { DesktopTestLocale } from "./_test-locale.js";
import { ThemeProvider, ToastHost } from "@ohmail/ui";

import messages from "../../webapp/messages/en.json";
import { DesktopGate } from "../src/DesktopGate.js";
import { bootSentence, LONG_PHASE_MS } from "../src/BootStatus.js";
import type { EngineStatus } from "../src/bridge-fetch.js";

/** The engine's phase is spoken at the foot of the frame, including during its visual grace. */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
interface Host {
  __TAURI_INTERNALS__?: { invoke: Invoke; transformCallback: (cb: unknown, once?: boolean) => number };
}
const host = globalThis as unknown as Host;

const STARTING: EngineStatus = {
  state: "starting",
  mode: "local",
  address: "someone@example.test",
  credentialState: "ready",
};

function shell(status: EngineStatus): void {
  host.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command) => {
      if (command === "engine_status") return status;
      if (command === "plugin:event|listen") return null;
      return null;
    },
  };
}

let root: Root | null = null;
let mountPoint: HTMLElement | null = null;

async function render(): Promise<void> {
  mountPoint = document.createElement("div");
  document.body.appendChild(mountPoint);
  root = createRoot(mountPoint);
  await act(async () => {
    root!.render(
      h(
        DesktopTestLocale,
        { locale: "en", messages: messages as never, timeZone: "UTC" },
        h(ThemeProvider, { storageKey: "ohmail.theme" }, h(ToastHost, null, h(DesktopGate, null))),
      ),
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  mountPoint?.remove();
  root = null;
  mountPoint = null;
  delete host.__TAURI_INTERNALS__;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("where the boot line stands", () => {
  it("the opening state has no centred card — the words are the sync line's shape, over the rail", async () => {
    vi.stubGlobal("innerWidth", 1440);
    shell(STARTING);
    await render();

    expect(mountPoint!.querySelector(".gate-card"), "the centred boot card is back").toBeNull();
    const rail = mountPoint!.querySelector(".gate-boot .fr-columns > .fr-opening-rail > .oh-rail");
    const line = rail?.querySelector(".oh-opening-line[role=status][aria-live=polite]");
    expect(line, "no live status in the rail").not.toBeNull();
    const css = readFileSync(resolve(process.cwd(), "packages/app/src/frame/opening-frame.css"), "utf8");
    expect(css).toMatch(/\.fr-opening \[role="status"\]\s*\{[^}]*margin: auto 0 0/);
    expect(rail!.lastElementChild).toBe(line);
    expect(line!.textContent).toBe("Opening your mailbox…");
  });

  it("is gone once the engine serves — the real rail takes the corner over", async () => {
    shell({ ...STARTING, state: "serving", mailboxId: "mbx-1" });
    // The serving path mounts the real client over the bridge; the two reads it makes at mount
    // (the snapshot and the mailbox list) need answers or the mount throws instead of rendering.
    const encode = (body: string): Uint8Array => {
      const meta = new TextEncoder().encode(JSON.stringify({ status: 200, statusText: "OK", h: [] }));
      const payload = new TextEncoder().encode(body);
      const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
      new DataView(out.buffer).setUint32(0, meta.byteLength, false);
      out.set(meta, 4);
      out.set(payload, 4 + meta.byteLength);
      return out;
    };
    host.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, payload) => {
        if (command === "engine_status") return { ...STARTING, state: "serving", mailboxId: "mbx-1" };
        if (command === "plugin:event|listen") return null;
        if (command === "engine_request") {
          const url = String(payload?.url ?? "");
          if (url.startsWith("/sync/snapshot")) {
            return encode(JSON.stringify({ asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 500 } }));
          }
          if (url.startsWith("/mailboxes")) return encode(JSON.stringify({ items: [] }));
          return encode(JSON.stringify({
            changes: { creates: [], updates: [], moves: [], deletes: [] },
            cursor: "MA", hasMore: false, serverTime: "2026-01-01T00:00:00.000Z",
          }));
        }
        return null;
      },
    };
    await render();

    expect(mountPoint!.querySelector(".gate-boot [role=status]"), "the boot line outlived the boot").toBeNull();
  });
});

describe("what the boot line says — the engine's phase, mapped, never echoed", () => {
  it("a replaying engine says so", async () => {
    shell({ ...STARTING, bootPhase: "replaying_wal" });
    await render();
    expect(mountPoint!.textContent).toContain("Replaying recent changes…");
  });

  it("with no phase yet, the generic sentence — the one true in every case", async () => {
    shell(STARTING);
    await render();
    expect(mountPoint!.textContent).toContain("Opening your mailbox…");
  });

  it("a phase this build does not know falls back rather than surfacing as a wire token", async () => {
    shell({ ...STARTING, bootPhase: "defragmenting_flux_capacitor" });
    await render();
    expect(mountPoint!.textContent).not.toContain("defragmenting_flux_capacitor");
    expect(mountPoint!.textContent).toContain("Opening your mailbox…");
  });

  it("the whole table, driven — every announced phase has words and every stranger has the fallback", () => {
    expect(bootSentence("creating_store")).toBe("Setting up your local mail store…");
    expect(bootSentence("opening_store")).toBe("Opening your local mail store…");
    expect(bootSentence("replaying_wal")).toBe("Replaying recent changes…");
    expect(bootSentence("migrating")).toBe("Updating your local mail store…");
    for (const stranger of [undefined, null, "", "preparing", "nonsense", "REPLAYING_WAL"]) {
      expect(bootSentence(stranger), `phase ${String(stranger)}`).toBe("Opening your mailbox…");
    }
  });
});

/**
 * ══ A WAIT WITH A NUMBER ON IT ════════════════════════════════════════════════════════════════
 *
 * The launch this pins: a 1.2 GB store spent 3 min 58 s applying twelve migrations behind
 * "Updating your local mail store…", still, and was reported as stuck. The engine now says which
 * migration it is on and how many there are, and the window counts — and, once the wait has
 * proved itself, says out loud that it can take minutes.
 */
describe("the store upgrade counts, and says when it may take minutes", () => {
  it("counts once there is more than one, and never invents a number", () => {
    expect(bootSentence("migrating", { applied: 3, pending: 12 }))
      .toBe("Updating your local mail store… (3 of 12)");
    expect(bootSentence("migrating", { applied: 0, pending: 12 }))
      .toBe("Updating your local mail store… (0 of 12)");
    // One migration has nothing to say that the sentence does not, and a count of one reads as a
    // stall; an engine that sent no numbers gets the sentence this window has always shown.
    expect(bootSentence("migrating", { applied: 0, pending: 1 })).toBe("Updating your local mail store…");
    expect(bootSentence("migrating", {})).toBe("Updating your local mail store…");
    expect(bootSentence("migrating")).toBe("Updating your local mail store…");
    // The count belongs to the one phase that has one.
    expect(bootSentence("opening_store", { applied: 3, pending: 12 }))
      .toBe("Opening your local mail store…");
  });

  it("the count reaches the window from the engine's own status", async () => {
    shell({ ...STARTING, bootPhase: "migrating", bootApplied: 3, bootPending: 12 });
    await render();
    expect(mountPoint!.textContent).toContain("Updating your local mail store… (3 of 12)");
  });

  it("the several-minutes sentence arrives only once the wait has, and belongs to this phase", async () => {
    shell({ ...STARTING, bootPhase: "migrating", bootApplied: 1, bootPending: 12 });
    await render();
    expect(mountPoint!.textContent, "promised a long wait before there was one")
      .not.toContain("This can take several minutes on a large mailbox.");

    await act(async () => { await vi.advanceTimersByTimeAsync(LONG_PHASE_MS); });
    expect(mountPoint!.textContent).toContain("This can take several minutes on a large mailbox.");
  });

  it("a phase that is not the upgrade never says it, however long it lasts", async () => {
    shell({ ...STARTING, bootPhase: "opening_store" });
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(LONG_PHASE_MS * 4); });
    expect(mountPoint!.textContent).not.toContain("several minutes");
  });
});
