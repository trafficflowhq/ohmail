/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";

import { NextIntlClientProvider } from "next-intl";
import messages from "../../webapp/messages/en.json";
import de from "../../webapp/messages/de.json";
import { DesktopAutoSuggest, autoSuggestCopyKey } from "../src/DesktopAutoSuggest.js";
import { desktopPaneLabel } from "../src/DesktopSettings.js";

/**
 * "SUGGEST FOR NEW SENDERS AUTOMATICALLY" — the row, mounted, on every state the engine can be in.
 *
 * ── WHY A RENDERING TEST AND NOT A SOURCE ASSERTION ─────────────────────────────────────────
 *
 * The claim under test is a CLAIM MADE TO A PERSON, and this project treats those as contracts:
 * the switch authorises an automatic path that asks a model on the installer's own key, so what
 * the row says about what is happening has to be true of what the engine will do. Three ways that
 * can be false, and none of them is visible to a test that reads this file's source:
 *
 *  1. THE ROW APPEARS ON A DOOR THAT DOES NOT SERVE IT. The hosted door arms this consent on its
 *     ACCOUNT and its engine answers 404 here; a row drawn anyway would be a second switch over a
 *     flag it does not write, and the direction that costs money is the one where the two disagree.
 *  2. THE ROW IS OFFERED WITH NO MODEL BEHIND IT. Nothing happens without one, so a switch that
 *     said only "on" would be reporting work that is not being done. It must say so instead — and
 *     it must still be usable, or somebody who arms it before setting up a key silently gets
 *     nothing when they do.
 *  3. THE SWITCH SHOWS WHAT WAS ASKED FOR RATHER THAN WHAT IS STORED. This is the person's only
 *     record of whether their own key is being spent unprompted, so a refused write must leave the
 *     control where it was.
 *
 * ── HOW TO WATCH IT FAIL ────────────────────────────────────────────────────────────────────
 *
 * Each mutation was run, seen red, and restored.
 *  · Delete the `!value.modelReady` arm from `autoSuggestCopy` → the no-model case says "Off" and
 *    claims senders are merely waiting for a press.
 *  · Make `readAutoSuggest` answer a 404 with a fabricated default instead of `not-served` → the
 *    hosted door draws a switch over a route that has no such setting. That mutation is on the
 *    TRANSPORT and not on the component, and the reason is worth knowing: the component holds one
 *    null for "no value", so hiding the row is not a decision it makes about 404s — the only way
 *    the row can wrongly appear is for the transport to invent a value.
 *  · Make `write` call `setValue({ ...value, on: next })` before the request → the refused-write
 *    case shows a switch that is on while the engine holds off.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
interface Host { __TAURI_INTERNALS__?: { invoke: Invoke } }
const host = globalThis as unknown as Host;

/** Encode an answer exactly as the shell's `engine_request` does — length, metadata, bytes. */
function encode(status: number, body: string): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "", h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

interface Asked { method: string; url: string; body?: string }

/**
 * A shell whose engine answers the READ with one thing and every WRITE with another.
 *
 * Two answers rather than one, because the interesting cases here are exactly the ones where they
 * differ: a write that is refused, and a write that lands on a different value than it asked for.
 */
function shellAnswering(read: { status: number; body: string }, write?: { status: number; body: string }) {
  const asked: Asked[] = [];
  host.__TAURI_INTERNALS__ = {
    invoke: async (command, payload) => {
      if (command !== "engine_request") return null;
      const bytes = Uint8Array.from((payload?.body as number[]) ?? []);
      const method = String(payload?.method ?? "GET");
      asked.push({
        method,
        url: String(payload?.url ?? ""),
        ...(bytes.byteLength > 0 ? { body: new TextDecoder().decode(bytes) } : {}),
      });
      const answer = method === "GET" ? read : (write ?? read);
      return encode(answer.status, answer.body);
    },
  };
  return asked;
}

const state = (o: {
  on: boolean;
  since: string | null;
  modelReady: boolean;
  provider: "anthropic" | "openai" | "ollama" | "opencode-go" | null;
}): string => JSON.stringify(o);

const ON = state({ on: true, since: "2026-08-14T00:00:00.000Z", modelReady: true, provider: "openai" });
const OFF = state({ on: false, since: null, modelReady: true, provider: "openai" });
const GO_OFF = state({ on: false, since: null, modelReady: true, provider: "opencode-go" });
const NO_MODEL = state({ on: false, since: null, modelReady: false, provider: null });
const NOT_SERVED = JSON.stringify({ error: { code: "not_found", message: "no such route" } });

let hostEl: HTMLDivElement;
let root: Root;

async function mount(locale: "en" | "de" = "en"): Promise<void> {
  hostEl = document.createElement("div");
  document.body.append(hostEl);
  root = createRoot(hostEl);
  /* THE CATALOGUE, which this row now reads through rather than carrying literals. Wrapped with
     the REAL `en.json` and not a stub, so every assertion below is still against the sentence
     that ships — the point of moving the strings was that a German install gets German, and a
     stubbed provider here would let the English drift unnoticed. */
  await act(async () => {
    root.render(h(
      NextIntlClientProvider,
      { locale, messages: (locale === "en" ? messages : de) as never, timeZone: "UTC" },
      h(DesktopAutoSuggest),
    ));
  });
  /* One more turn: the row reads its value in an effect, so the first render is always the empty
     one and every assertion belongs after the answer has landed. */
  await act(async () => { await Promise.resolve(); });
}

const text = (): string => hostEl.textContent ?? "";
const theSwitch = (): HTMLButtonElement | null =>
  hostEl.querySelector<HTMLButtonElement>('button[role="switch"]');

afterEach(async () => {
  await act(() => root.unmount());
  hostEl.remove();
  delete host.__TAURI_INTERNALS__;
});

describe("the automatic-suggestion row on the standalone door", () => {
  it("says what it does, and names the model as the installer's own", async () => {
    const asked = shellAnswering({ status: 200, body: ON });
    await mount();

    expect(theSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(text()).toContain("Suggest for new senders automatically");
    // The two halves of the claim: WHEN it happens, and that it still decides nothing.
    expect(text()).toContain("finishes bringing in new mail");
    expect(text()).toContain("every sender waits for you");
    // WHAT LEAVES THE MACHINE, on screen at the same moment the switch is on.
    expect(text()).toContain("the model you configured");
    // `GET /consent` is the act on suggestions' read, the row drawn beneath this one.
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual(["GET /consent", "GET /local/auto-suggest"]);
  });

  it("shows the allowance disclosure before enabling Go background suggestions, but not for another provider", async () => {
    shellAnswering({ status: 200, body: GO_OFF });
    await mount();
    expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain(messages.desktopScreener.autoSuggestGoAllowance);

    await act(() => root.unmount());
    hostEl.remove();
    const otherProvider = shellAnswering({ status: 200, body: OFF });
    await mount();
    expect(text()).not.toContain(messages.desktopScreener.autoSuggestGoAllowance);
    expect(otherProvider.map((a) => `${a.method} ${a.url}`)).toEqual([
      "GET /consent", "GET /local/auto-suggest",
    ]);
  });

  it("renders the Go allowance disclosure in German", async () => {
    shellAnswering({ status: 200, body: GO_OFF });
    await mount("de");
    expect(text()).toContain(de.desktopScreener.autoSuggestGoAllowance);
    expect(de.desktopScreener.autoSuggestGoAllowance).not.toBe(messages.desktopScreener.autoSuggestGoAllowance);
  });

  it("promises nothing while it is off", async () => {
    shellAnswering({ status: 200, body: OFF });
    await mount();
    expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain("until you press Suggest");
    // The outbound note belongs to the state where something is actually going out.
    expect(text()).not.toContain("the model you configured");
  });

  /**
   * THE HONEST-COPY CASE, and the reason this row reports the engine's answer rather than its own.
   *
   * An install with no model is a complete, supported way to run this app — rules alone are the
   * product's floor. The pass can do nothing there, so the row must say so rather than present a
   * switch whose only effect is to store a flag. It must ALSO still write, so that arming it first
   * and adding a key afterwards works.
   */
  it("says there is no model to run it with, and still lets the setting be armed", async () => {
    const asked = shellAnswering(
      { status: 200, body: NO_MODEL },
      { status: 200, body: state({ on: true, since: "2026-08-14T00:00:00.000Z", modelReady: false, provider: null }) },
    );
    await mount();

    expect(text()).toContain("No model is set up on this computer yet");
    expect(text()).toContain("nothing is suggested");
    const control = theSwitch()!;
    expect(control.hasAttribute("disabled")).toBe(false);

    await act(async () => { control.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      "GET /consent", "GET /local/auto-suggest", "PUT /local/auto-suggest",
    ]);
    expect(asked[2]!.body).toBe(JSON.stringify({ on: true }));
    // ARMED, and STILL SAYING SO — the sentence follows the model, not the switch, so nobody is
    // told work is happening because they flipped something.
    expect(theSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(text()).toContain("No model is set up on this computer yet");
    expect(text()).not.toContain("the model you configured");
  });

  /**
   * AND IT POINTS AT A PANE THE NAV ACTUALLY DRAWS.
   *
   * The actionable half of that sentence said "under This install" — the pane's OLD heading. It is
   * `desktopPaneLabel()` now ("Desktop"), which `DesktopGate` hands straight to the Settings nav,
   * so the instruction named a heading no window had drawn since the rename. Pinned against the
   * constant and not against a second literal, because a second literal is exactly what drifted.
   */
  it("sends somebody to the pane the nav actually draws", () => {
    /* TWO STEPS NOW, and the split is the change: the function answers which of the three
       sentences this state owes, and the catalogue holds the sentence. It returned the English
       text until the copy moved into `messages/*.json`, which is what kept this row in English
       on a German install. Both halves are still pinned — the arm, and the words it selects —
       and the words are read out of the shipped catalogue rather than restated here. */
    const key = autoSuggestCopyKey({ on: false, since: null, modelReady: false, provider: null });
    expect(key).toBe("autoSuggestNoModel");
    const said = messages.desktopScreener[key];
    expect(said).toContain(`under ${desktopPaneLabel()}`);
    expect(said).not.toContain("under This install");
  });

  it("the three arms select three DIFFERENT sentences, and the German ones exist too", () => {
    /* The table, which is the whole of what the function is. It was three literals returned by
       three arms; now it is three keys, and a key that resolved to nothing would be a raw string
       in the pane — the failure `desktop-messages.test.ts` catches for a whole namespace and
       nothing catches for one key. */
    const keys = [
      autoSuggestCopyKey({ on: false, since: null, modelReady: false, provider: null }),
      autoSuggestCopyKey({ on: false, since: null, modelReady: true, provider: "openai" }),
      autoSuggestCopyKey({ on: true, since: "2026-09-02T09:00:00.000Z", modelReady: true, provider: "openai" }),
    ];
    expect(keys).toEqual(["autoSuggestNoModel", "autoSuggestOff", "autoSuggestOn"]);
    expect(new Set(keys).size, "two arms select the same sentence").toBe(3);
    for (const k of keys) {
      expect(messages.desktopScreener[k], `en.json has no ${k}`).toBeTruthy();
      expect(de.desktopScreener[k], `de.json has no ${k}`).toBeTruthy();
      expect(de.desktopScreener[k], `${k} was never translated`)
        .not.toBe(messages.desktopScreener[k]);
    }
  });

  it("draws nothing on a door that does not serve the route", async () => {
    shellAnswering({ status: 404, body: NOT_SERVED });
    await mount();
    // Not a disabled switch and not an error card: this consent lives on the account there, and a
    // second control over it in this window is the thing being avoided.
    expect(text()).toBe("");
    expect(theSwitch()).toBeNull();
  });

  it("leaves the switch where it was when the write is refused, and says so", async () => {
    shellAnswering(
      { status: 200, body: OFF },
      { status: 500, body: JSON.stringify({ error: { message: "the store would not take it" } }) },
    );
    await mount();

    await act(async () => { theSwitch()!.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain("That did not save. Nothing has changed.");
  });
});
