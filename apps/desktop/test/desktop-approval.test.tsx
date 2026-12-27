/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DOOR_COPY } from "../src/door-copy.js";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * THE ONE-CONFIRM SIGN-IN, on the screen: "Sign in with browser" asks the engine for a request,
 * opens the approval page BY ITS ID (never a URL), and waits while the engine polls — no code to
 * copy, and on a door already chosen no address either. A busy server is a wait with its own line,
 * a request that runs out says so and stops polling, a refusal ends it with the engine's sentence,
 * and a hosted service with no approval door drops to the code path by name.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const ID = "4f9a3c1e-2b7d-4e8f-9a01-23456789abcd";

function encode(status: number, body = "", statusText = "OK"): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText, h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

interface Host {
  __TAURI_INTERNALS__?: {
    invoke: (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
    transformCallback: (cb: (payload: unknown) => void, once?: boolean) => number;
  };
}
const host = globalThis as unknown as Host;

let asked: { command: string; payload?: Record<string, unknown> }[] = [];
/** What `POST /cloud/signin/approval` answers. */
let approval: () => Uint8Array;
/** What each `{approval: true}` poll answers, in order; the last repeats. */
let polls: Uint8Array[];
/** The engine's approval verdict, as its `/health` carries it (`approval-verdict.ts`). */
let verdict: Record<string, unknown> | null;
/** How many times the window ended a wait at the engine (`DELETE /cloud/signin/approval`). */
let stops: number;

/** The error code a framed engine answer carries when its status is a refusal, else null. */
function refusedCode(framed: Uint8Array): string | null {
  const metaLength = new DataView(framed.buffer, framed.byteOffset).getUint32(0, false);
  const meta = JSON.parse(new TextDecoder().decode(framed.subarray(4, 4 + metaLength))) as { status: number };
  if (meta.status < 400) return null;
  const body = new TextDecoder().decode(framed.subarray(4 + metaLength));
  try {
    return (JSON.parse(body) as { error?: { code?: string } }).error?.code ?? null;
  } catch {
    return null;
  }
}

const pending = (note?: string): Uint8Array =>
  encode(202, JSON.stringify({ status: "pending", retryAfterMs: 2000, ...(note ? { note } : {}) }));

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  approval = () => encode(200, JSON.stringify({ approvalId: ID, expiresIn: 300, deviceCode: '012345' }));
  polls = [pending()];
  verdict = null;
  stops = 0;
  let next = 1;
  host.__TAURI_INTERNALS__ = {
    transformCallback: () => next++,
    invoke: async (command, payload) => {
      asked.push({ command, payload });
      if (command === "engine_configure") return { state: "starting", mode: "cloud" };
      if (command === "engine_status") {
        return { state: "serving", mode: "cloud", mailboxId: "mbx-1", credentialState: "absent" };
      }
      if (command === "engine_request") {
        const url = String(payload?.url ?? "");
        if (url === "/cloud/signin/approval" && payload?.method === "DELETE") {
          stops += 1;
          verdict = null;
          return encode(204, "");
        }
        if (url === "/cloud/signin/approval") {
          verdict = { state: "pending", note: null, expiresAt: new Date(Date.now() + 300_000).toISOString() };
          return approval();
        }
        if (url === "/health") return encode(200, JSON.stringify({ ok: true, ...(verdict ? { approval: verdict } : {}) }));
        if (url === "/cloud/signin") {
          const answer = polls.length > 1 ? polls.shift()! : polls[0]!;
          // As the engine does: a refused poll ENDS the verdict with its code (`cloud-engine.ts`).
          const ended = refusedCode(answer);
          if (ended !== null && verdict !== null) verdict = { state: "ended", code: ended, expiresAt: verdict.expiresAt };
          return answer;
        }
        return encode(404, "{}", "Not Found");
      }
      if (command === "open_link") return null;
      if (command === "plugin:event|listen") return next;
      throw new Error(`unexpected command ${command}`);
    },
  };
});

let root: Root | null = null;
let mountPoint: HTMLElement | null = null;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  mountPoint?.remove();
  root = null;
  mountPoint = null;
  delete host.__TAURI_INTERNALS__;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount(cloudAction: "configure" | "signIn"): Promise<{ el: HTMLElement; entered: unknown[] }> {
  vi.resetModules();
  const { DoorChooser } = await import("../src/DoorChooser.js");
  const { DesktopTestLocale } = await import("./_test-locale.js");
  const entered: unknown[] = [];
  mountPoint = document.createElement("div");
  document.body.appendChild(mountPoint);
  root = createRoot(mountPoint);
  await act(async () => {
    root!.render(h(DesktopTestLocale, null, h(DoorChooser, { start: "cloud", cloudAction, onEntered: (r: unknown) => entered.push(r) })));
  });
  return { el: mountPoint, entered };
}

function buttonSaying(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...el.querySelectorAll("button")].filter((b) => (b.textContent ?? "").includes(label));
  if (found.length !== 1) throw new Error(`expected one button saying "${label}", found ${found.length}`);
  return found[0]!;
}
const click = async (b: HTMLButtonElement): Promise<void> => {
  await act(async () => { b.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
};
const elapse = async (ms: number): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
async function type(el: HTMLElement, id: string, value: string): Promise<void> {
  const input = el.querySelector<HTMLInputElement>(`#${id}`)!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
const pollsMade = (): number =>
  asked.filter((a) => a.command === "engine_request" && a.payload?.url === "/cloud/signin").length;

describe("the browser path is one confirm, not a code", () => {
  it("offers another way to sign in when the browser cannot open an approval", async () => {
    const invoke = host.__TAURI_INTERNALS__!.invoke;
    host.__TAURI_INTERNALS__!.invoke = async (command, payload) => {
      if (command === "open_link") throw new Error("no browser");
      return invoke(command, payload);
    };
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    for (const retry of [false, true]) {
      if (retry) await click(buttonSaying(el, "Open the browser again"));
      expect(el.textContent).not.toContain("link-desktop");
      expect(el.textContent).toContain("Set a default browser");
    }
    await click(buttonSaying(el, "Other ways to sign in"));
    expect(buttonSaying(el, "Use my password instead")).toBeTruthy();
  });

  it("shows a mistake only for the poll that rejected a code", async () => {
    polls = [encode(202, JSON.stringify({ status: "pending", browserCodeRequired: true, retryAfterMs: 2000 }))];
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    await type(el, "cloud-browser-code", "6".repeat(6));
    await click(buttonSaying(el, "Verify code"));
    await elapse(2000);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    await elapse(2000);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps a submitted code through busy polls and clears an old mistake", async () => {
    const prompt = encode(202, JSON.stringify({ status: "pending", browserCodeRequired: true, retryAfterMs: 2000 }));
    polls = [prompt, pending("busy"), pending("unreachable"), prompt, prompt];
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    await type(el, "cloud-browser-code", "6".repeat(6));
    await click(buttonSaying(el, "Verify code"));
    for (let i = 0; i < 3; i++) await elapse(2000);
    const sent = asked.filter(a => a.payload?.url === "/cloud/signin").slice(1);
    expect(sent.length).toBe(3);
    expect(sent.every(a => {
      const body = new TextDecoder().decode(Uint8Array.from(a.payload!.body as number[]));
      return JSON.parse(body).browserCode === "6".repeat(6);
    })).toBe(true);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    await elapse(2000);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it("takes the browser code on the computer when the networks differ", async () => {
    const prompt = encode(202, JSON.stringify({ status: "pending", browserCodeRequired: true, retryAfterMs: 2000 }));
    polls = [prompt, encode(200, JSON.stringify({ status: "signed_in" }))];
    const { el, entered } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    expect(el.querySelector("#cloud-browser-code")).not.toBeNull();
    const submit = buttonSaying(el, "Verify code");
    expect(submit.disabled).toBe(true);
    await type(el, "cloud-browser-code", "6".repeat(6));
    await click(submit);
    await elapse(2000);
    const claims = asked.filter(a => a.payload?.url === "/cloud/signin").map(a => {
      const body = new TextDecoder().decode(Uint8Array.from(a.payload!.body as number[]));
      return JSON.parse(body).browserCode;
    });
    expect(claims[0] === undefined && claims[1] === "6".repeat(6)).toBe(true);
    expect(entered).toHaveLength(1);
  });

  it("keeps the browser available beside the manual field without losing typed digits", async () => {
    approval = () => encode(200, JSON.stringify({ approvalId: ID, expiresIn: 300, returnsProof: true }));
    polls = [encode(202, JSON.stringify({ status: "pending", browserCodeRequired: true, retryAfterMs: 2000 }))];
    const { el } = await mount("signIn");
    await click(buttonSaying(el, DOOR_COPY.cloudOtherWays));
    await click(buttonSaying(el, DOOR_COPY.cloudUseBrowser));
    await click(buttonSaying(el, DOOR_COPY.cloudOpenBrowser));
    await elapse(2000);
    await type(el, "cloud-browser-code", "12");
    await click(buttonSaying(el, DOOR_COPY.cloudReopen));
    expect(el.querySelector<HTMLInputElement>("#cloud-browser-code")!.value).toBe("12");
    const requests = asked.filter(a => a.payload?.url === "/cloud/signin/approval");
    expect(requests.map(a => a.payload?.method)).toEqual(["POST", "GET"]);
    expect(asked.filter(a => a.command === "open_link").map(a => a.payload))
      .toEqual(Array(2).fill({ key: "approve", request: ID }));
  });

  it("opens the same pending request again without replacing the verifier", async () => {
    approval = () => encode(200, JSON.stringify({ approvalId: ID, expiresIn: 300, returnsProof: true }));
    const { el } = await mount("signIn");
    await click(buttonSaying(el, DOOR_COPY.cloudOtherWays));
    await click(buttonSaying(el, DOOR_COPY.cloudUseBrowser));
    await click(buttonSaying(el, DOOR_COPY.cloudOpenBrowser));
    await click(buttonSaying(el, DOOR_COPY.cloudReopen));
    const requests = asked.filter(a => a.payload?.url === "/cloud/signin/approval");
    expect(requests.map(a => a.payload?.method)).toEqual(["POST", "GET"]);
    const opened = asked.filter(a => a.command === "open_link");
    expect(opened.map(a => a.payload)).toEqual(Array(2).fill({ key: "approve", request: ID }));
  });

  it("on a door already chosen: no address, the page opened by its request id, signed in on approval", async () => {
    polls = [pending(), pending(), encode(200, JSON.stringify({ status: "signed_in" }))];
    const { el, entered } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    expect(el.querySelector("#cloud-address"), "the approval asked for an address").toBeNull();
    expect(el.querySelector("#cloud-handoff"), "the approval asked for a code").toBeNull();

    await click(buttonSaying(el, "Open ohmail.app"));
    expect(asked.some((a) => a.command === "engine_configure"), "a chosen door was reconfigured").toBe(false);
    const opened = asked.filter((a) => a.command === "open_link");
    expect(opened.map((a) => a.payload)).toEqual([{ key: "approve", request: ID }]);
    expect(el.textContent).toContain("Waiting for your browser…");
    expect(el.textContent).toContain("012345");

    await elapse(2000);
    await elapse(2000);
    expect(entered).toHaveLength(0);
    await elapse(2000);
    expect(entered).toHaveLength(1);
    expect(pollsMade()).toBe(3);
  });

  it("on a fresh door: the address names the mailbox it will hold, and the door is configured first", async () => {
    polls = [encode(200, JSON.stringify({ status: "signed_in" }))];
    const { el, entered } = await mount("configure");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    const label = el.querySelector('label[for="cloud-address"]')?.textContent ?? "";
    expect(label).toMatch(/^The ohmail mailbox this .+ will hold$/);
    await type(el, "cloud-address", "mila@lichtgrat.example");
    await click(buttonSaying(el, "Open ohmail.app"));
    const order = asked.map((a) => (a.command === "engine_request" ? String(a.payload!.url) : a.command));
    expect(order.indexOf("engine_configure")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("engine_configure")).toBeLessThan(order.indexOf("/cloud/signin/approval"));
    await elapse(2000);
    expect(entered).toHaveLength(1);
  });

  it("a busy server is a wait with its own line, never a refusal", async () => {
    polls = [pending("busy"), encode(200, JSON.stringify({ status: "signed_in" }))];
    const { el, entered } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    expect(el.textContent).toContain("The ohmail server is busy. Still waiting.");
    await elapse(2000);
    expect(entered).toHaveLength(1);
  });

  it("the request's own lifetime ends the wait, with a sentence, and the polling stops", async () => {
    approval = () => encode(200, JSON.stringify({ approvalId: ID, expiresIn: 5 }));
    const { el, entered } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    await elapse(2000);
    await elapse(2000);
    expect(el.textContent).toContain("This request expired before it was confirmed. Start again.");
    const made = pollsMade();
    await elapse(10_000);
    expect(pollsMade(), "the loop kept polling past the request's lifetime").toBe(made);
    expect(entered).toHaveLength(0);
  });

  it("a refusal ends the request with the engine's sentence", async () => {
    polls = [encode(410, JSON.stringify({ error: { code: "approval_denied", message: "This request was declined in the browser." } }), "Gone")];
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    expect(el.textContent).toContain("This request was declined in the browser.");
    const made = pollsMade();
    await elapse(10_000);
    expect(pollsMade()).toBe(made);
  });

  it("each ending of a request is this window's own sentence, whatever the engine's words were", async () => {
    for (const [code, said] of [
      ["approval_used", "This request was already used. Start again."],
      ["approval_expired", "This request expired before it was confirmed. Start again."],
      ["approval_denied", "This request was declined in the browser."],
    ] as const) {
      polls = [encode(410, JSON.stringify({ error: { code, message: `engine words for ${code}` } }), "Gone")];
      const { el } = await mount("signIn");
      await click(buttonSaying(el, "Other ways to sign in"));
      await click(buttonSaying(el, "Sign in with browser"));
      await click(buttonSaying(el, "Open ohmail.app"));
      await elapse(2000);
      expect(el.textContent).toContain(said);
      expect(el.textContent).not.toContain("engine words");
      await act(async () => { root!.unmount(); });
      root = null;
      mountPoint?.remove();
    }
  });

  it("no approval door on the hosted side: the code path, by name", async () => {
    approval = () => encode(409, JSON.stringify({
      error: { code: "approval_not_offered", message: "Your ohmail Cloud does not offer browser approval yet. Type a code instead." },
    }), "Conflict");
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    expect(el.textContent).toContain("Your ohmail Cloud does not offer browser approval yet. Type a code instead.");
    expect(el.querySelector("#cloud-handoff"), "the code field did not appear").not.toBeNull();
    expect(asked.some((a) => a.command === "open_link")).toBe(false);
  });

  it("Type a code instead stops the wait: no poll after the press", async () => {
    const { el } = await mount("signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(2000);
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Type a code instead"));
    const made = pollsMade();
    await elapse(10_000);
    expect(pollsMade()).toBe(made);
    expect(el.querySelector("#cloud-handoff")).not.toBeNull();
  });
});

/**
 * THE WAIT OUTLIVES THE WINDOW THAT STARTED IT (DESKTOP-APPROVAL-WAIT-LIVES-IN-THE-WINDOW). The
 * engine holds the request and says its verdict on `/health`; a chooser closed, reloaded or
 * re-routed took the wait with it, so a confirm after that signed nothing in. Every Cloud chooser
 * now resumes the engine's wait on mount, and only Back, Cancel and "Type a code instead" end it
 * there. Mutations watched red: the mount read removed; the stop sent on unmount.
 */
describe("the wait belongs to the engine, not to the chooser", () => {
  const DOOR_COPY_DENIED = "This request was declined in the browser.";
  const DOOR_COPY_EXPIRED = "This request expired before it was confirmed. Start again.";
  const remount = async (cloudAction: "configure" | "signIn") => {
    await act(async () => { root!.unmount(); });
    mountPoint!.remove();
    root = null;
    return mount(cloudAction);
  };

  it("a new chooser resumes the wait, and a confirm made after the reopen signs in", async () => {
    polls = [pending(), pending(), pending(), encode(200, JSON.stringify({ status: "signed_in" }))];
    const first = await mount("signIn");
    await click(buttonSaying(first.el, "Other ways to sign in"));
    await click(buttonSaying(first.el, "Sign in with browser"));
    await click(buttonSaying(first.el, "Open ohmail.app"));
    await elapse(2000);
    const before = pollsMade();
    let releaseHealth!: () => void;
    const healthHeld = new Promise<void>((resolve) => { releaseHealth = resolve; });
    const invoke = host.__TAURI_INTERNALS__!.invoke;
    host.__TAURI_INTERNALS__!.invoke = async (command, payload) => {
      if (command === "engine_request" && payload?.url === "/health") await healthHeld;
      return invoke(command, payload);
    };

    const second = await remount("signIn");
    expect(stops, "closing the chooser ended the wait at the engine").toBe(0);
    await click(buttonSaying(second.el, "Other ways to sign in"));
    await click(buttonSaying(second.el, "Sign in with browser"));
    const disabledWhileReading = buttonSaying(second.el, "Open ohmail.app").disabled;
    await act(async () => { releaseHealth(); });
    expect(stops, "selecting browser sign-in cancelled the held approval").toBe(0);
    expect(disabledWhileReading, "the approval start was enabled before reading the saved wait").toBe(true);
    expect(second.el.textContent, "the reopened chooser did not say it is waiting").toContain("Waiting for your browser…");
    const resumed = buttonSaying(second.el, DOOR_COPY.cloudReopen);
    expect(resumed.disabled).toBe(false);
    await click(resumed);
    expect(asked.filter(a => a.payload?.url === "/cloud/signin/approval").map(a => a.payload?.method)).toEqual(["POST", "GET"]);
    expect(asked.filter(a => a.command === "open_link").map(a => a.payload)).toEqual(Array(2).fill({ key: "approve", request: ID }));
    await elapse(2000);
    await elapse(2000);
    await elapse(2000);
    expect(pollsMade(), "nothing polled after the reopen").toBeGreaterThan(before);
    expect(second.entered, "the confirm made after the reopen signed nothing in").toHaveLength(1);
  });

  it("Back ends the wait at the engine, and a chooser opened after it resumes nothing", async () => {
    const first = await mount("signIn");
    await click(buttonSaying(first.el, "Other ways to sign in"));
    await click(buttonSaying(first.el, "Sign in with browser"));
    await click(buttonSaying(first.el, "Open ohmail.app"));
    await click(buttonSaying(first.el, "Back"));
    expect(stops).toBe(1);
    const second = await remount("signIn");
    expect(second.el.textContent).not.toContain("Waiting for your browser…");
  });

  it("an ended wait is said once, and ended at the engine so it is not said again", async () => {
    verdict = { state: "ended", code: "approval_denied", expiresAt: new Date(Date.now()).toISOString() };
    const { el } = await mount("signIn");
    await elapse(0);
    expect(el.textContent).toContain(DOOR_COPY_DENIED);
    expect(stops).toBe(1);
    expect(pollsMade(), "an ended request was polled").toBe(0);
  });

  it("a resumed wait stops at the ENGINE's expiry, with the expired sentence", async () => {
    verdict = { state: "pending", note: null, expiresAt: new Date(Date.now() + 3_000).toISOString() };
    const { el } = await mount("signIn");
    expect(el.textContent).toContain("Waiting for your browser…");
    await elapse(2000);
    await elapse(2000);
    await elapse(2000);
    expect(el.textContent).toContain(DOOR_COPY_EXPIRED);
    const made = pollsMade();
    await elapse(8000);
    expect(pollsMade(), "the wait polled past its own expiry").toBe(made);
  });

  it("CONTROL: a chooser that opens on the doors asks the engine nothing about a browser approval", async () => {
    vi.resetModules();
    const { DoorChooser } = await import("../src/DoorChooser.js");
    const { DesktopTestLocale } = await import("./_test-locale.js");
    mountPoint = document.createElement("div");
    document.body.appendChild(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(h(DesktopTestLocale, null, h(DoorChooser, { start: "doors", onEntered: () => undefined }))); });
    expect(asked.some((a) => a.payload?.url === "/health")).toBe(false);
  });
});

/**
 * THE PRESS THE GATE RE-ROUTES. Switching to Cloud from Settings configures the door first, and the
 * configure re-keys the gate: the overlay's chooser goes and the pre-auth chooser mounts while the
 * request is still being made (measured on the lane's own build: the new chooser read `/health`
 * 300 ms before the engine logged the request, showed the password form, and no page opened). The
 * mount read waits for a request in flight; the press that outlived its chooser still opens the page;
 * a stopping press made meanwhile ends the request at the engine. Mutations watched red: the wait
 * for the request in flight dropped; the outlived press's page not opened; its stop not sent; the
 * switch labelled by `viaBrowser` alone.
 */
describe("a press the gate re-routes keeps its wait", () => {
  let release: () => void = () => undefined;
  const holdTheRequest = (): void => {
    const held = new Promise<void>((r) => { release = r; });
    const inner = host.__TAURI_INTERNALS__!.invoke;
    host.__TAURI_INTERNALS__!.invoke = async (command, payload) => {
      if (command === "engine_request" && payload?.url === "/cloud/signin/approval" && payload?.method !== "DELETE") {
        await held;
      }
      return inner(command, payload);
    };
  };
  const pagesOpened = (): number =>
    asked.filter((a) => a.command === "open_link" && a.payload?.request === ID).length;
  const shared = async () => {
    vi.resetModules();
    const { DoorChooser } = await import("../src/DoorChooser.js");
    const { DesktopTestLocale } = await import("./_test-locale.js");
    mountPoint = document.createElement("div");
    document.body.appendChild(mountPoint);
    root = createRoot(mountPoint);
    const render = async (key: string, cloudAction: "configure" | "signIn") => {
      await act(async () => { root!.render(h(DesktopTestLocale, null, h(DoorChooser, { key, start: "cloud", cloudAction, onEntered: () => undefined }))); });
    };
    return { el: mountPoint, render };
  };

  it("the chooser mounted while the request is made resumes it, and the page opens once", async () => {
    holdTheRequest();
    const { el, render } = await shared();
    await render("overlay", "configure");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await type(el, "cloud-address", "mila@lichtgrat.example");
    await click(buttonSaying(el, "Open ohmail.app"));
    await render("pre-auth", "signIn");
    await act(async () => { release(); });
    await elapse(0);
    expect(el.textContent, "the re-routed chooser did not resume the wait").toContain("Waiting for your browser…");
    expect(pagesOpened(), "the press's page did not open").toBe(1);
    expect(stops).toBe(0);
  });

  it("a stopping press made while the request is made ends it at the engine", async () => {
    holdTheRequest();
    const { el, render } = await shared();
    await render("card", "signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Type a code instead"));
    await act(async () => { release(); });
    await elapse(0);
    expect(stops, "the request a stopped press made was left at the engine").toBe(1);
    expect(pagesOpened()).toBe(0);
  });

  it("a wait resumed on the password card offers the password, and that press ends the wait", async () => {
    verdict = { state: "pending", note: null, expiresAt: new Date(Date.now() + 300_000).toISOString() };
    const { el } = await mount("signIn");
    await elapse(0);
    expect(el.textContent).toContain("Waiting for your browser…");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Use my password instead"));
    expect(stops).toBe(1);
    expect(el.querySelector("#cloud-password"), "the press did not open the password form").not.toBeNull();
  });

  it("CONTROL: a press nothing re-routes opens its page once and resumes nothing twice", async () => {
    const { el, render } = await shared();
    await render("card", "signIn");
    await click(buttonSaying(el, "Other ways to sign in"));
    await click(buttonSaying(el, "Sign in with browser"));
    await click(buttonSaying(el, "Open ohmail.app"));
    await elapse(0);
    expect(el.textContent).toContain("Waiting for your browser…");
    expect(pagesOpened()).toBe(1);
    expect(stops).toBe(0);
  });
});
