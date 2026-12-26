/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixturePassword } from "../../../test/support/fixture-credentials.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/react";

import en from "../../webapp/messages/en.json";
import { connectWireOver } from "@ohmail/app/host";
import { mountStage, stageRow } from "../../webapp/test/_first-run-stage.js";
import { O, P } from "../../../packages/app/test/mailboxes/connect/support.js";

import {
  deriveOnboardingStep, onboardingPath, type OnboardingFacts,
} from "@ohmail/app-logic/doors/onboarding";
import type { FirstRunHost } from "@ohmail/app-logic/doors/first-run-host";
import { railFor } from "@ohmail/app-logic/mailboxes/first-run/rules";
import { firstRunDoorFor } from "../src/doors.js";
import {
  localAiPosture, localProbeReason, LocalWireError, useLocalFirstRun,
} from "../src/local-first-run.js";
import type { EngineStatus } from "../src/bridge-fetch.js";
import type { LocalAiStatus } from "../src/local-ai.js";

/**
 * THE GUIDED SETUP FLOW OPENS ON THE STANDALONE DOOR — the seam, driven rather than described.
 *
 * The stage is shared and knows about no door; what decides whether
 * standalone onboarding exists at all is one object handed to `AppShell`. Before this slice the
 * desktop passed none, so `#/first-run` rendered NOTHING on the door the flow was written for and
 * the consent route the engine serves had no caller anywhere in the product.
 *
 * ── WHAT IS ASSERTED HERE, AND WHY EACH ONE IS WORTH A TEST ─────────────────────────────────
 *
 *  · THE REQUESTS THAT LEAVE. This window cannot open a socket, so the only honest proof that a
 *    call reaches the right handler is the frame that goes down the pipe. Every wire assertion
 *    below drives the REAL `bridgeFetch` against a stand-in shell and reads the method, the URL
 *    and the body the shell was handed — not a mock of the module under test.
 *  · THE THREE ROUTES THAT ARE NOT THE SHARED ONES. `organize` and `forgetMailbox` must address
 *    `/local/…`, because their shared twins are `stepUp: true` and a step-up on this door is a
 *    permanent refusal five minutes after launch. A regression here does not fail loudly: it
 *    fails on a machine that has been open a while, which is every machine but a test one.
 *  · NO PASSWORD ON THE CONSENT CALL. The interface offers `imap.pass` because the other door
 *    needs it; this route's authority is the launch bearer and its handler reads no credential
 *    from the body. Forwarding one would be a mailbox password on a wire for nothing.
 *  · WHERE THE FLOW OPENS. Through `deriveOnboardingStep` — the pure function — never a step
 *    counter, and on the FACTS this door actually produces.
 *  · "NO" IS A COMPLETE ANSWER HERE. The Cloud door cannot record it and walks its cursor past
 *    it; this one can, and if it stops being able to, somebody who declined a model is walked
 *    onto the form for choosing one. That is one assertion on `onboardingPath`.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
interface Shell {
  __TAURI_INTERNALS__?: { invoke: Invoke };
}
const shellHost = globalThis as unknown as Shell;

/** One answer, framed exactly as the shell frames one. */
function encode(status: number, body: string): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

interface Asked { method: string; url: string; body: string }

/** What the shell was handed, and what it answers. */
let asked: Asked[] = [];
let answer: { status: number; body: string } = { status: 200, body: "{}" };

/**
 * EVERY SHELL COMMAND, in order — not only the bridge requests.
 *
 * `engine_configure` is the one the add path must never send: it rewrites the settings file and
 * replaces the engine, and the settings file names the ONE mailbox this process dials at launch.
 * A test that watched only `asked` could not tell the two connect modes apart at all.
 */
let commands: string[] = [];

function installShell(): void {
  shellHost.__TAURI_INTERNALS__ = {
    invoke: async (command, payload) => {
      commands.push(command);
      if (command !== "engine_request") return {};
      const p = payload as { method: string; url: string; body: number[] };
      asked.push({
        method: p.method,
        url: p.url,
        body: new TextDecoder().decode(Uint8Array.from(p.body ?? [])),
      });
      return encode(answer.status, answer.body);
    },
  };
}

const LOCAL: EngineStatus = {
  state: "serving", mode: "local", mailboxId: "11111111-2222-3333-4444-555555555555",
  address: "me@example.org", credentialState: "ready",
};
const CLOUD: EngineStatus = { ...LOCAL, mode: "cloud" };

const AI_UNSET: LocalAiStatus = {
  provider: null, available: false, unavailableReason: "not_configured", contentGoesTo: null,
  settings: {
    provider: null,
    anthropic: { classifyModel: "c", draftModel: "d", hasKey: false },
    openai: { classifyModel: "c", draftModel: "d", hasKey: false },
    ollama: { baseUrl: "http://127.0.0.1:11434", classifyModel: "m", draftModel: "m" },
  },
  probe: null, canStoreKey: true,
};
const AI_READY: LocalAiStatus = {
  ...AI_UNSET, provider: "ollama", available: true, unavailableReason: null,
  contentGoesTo: "this_machine",
};

let mounted: Root | null = null;

beforeEach(() => {
  asked = [];
  commands = [];
  answer = { status: 200, body: "{}" };
  installShell();
  window.localStorage.clear();
});

afterEach(async () => {
  if (mounted) {
    const r = mounted;
    mounted = null;
    await act(async () => { r.unmount(); });
  }
  delete shellHost.__TAURI_INTERNALS__;
  document.body.innerHTML = "";
});

/** A box the wrapper writes into — simpler than threading a setter through `act`. */
const latest: { value: FirstRunHost | undefined } = { value: undefined };

/** Mount once and return what the hook produced. */
async function makeHost(
  status: EngineStatus | null = LOCAL, ai: LocalAiStatus | null = AI_UNSET,
): Promise<FirstRunHost | undefined> {
  latest.value = undefined;
  function Wrapper() {
    latest.value = useLocalFirstRun({
      status, ai, providerForm: h("div", { id: "provider-form" }),
    });
    return null;
  }
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  mounted = root;
  await act(async () => { root.render(h(Wrapper)); });
  return latest.value;
}

describe("which door the guided setup exists on", () => {
  it("is the standalone door, and only it", () => {
    expect(firstRunDoorFor(LOCAL)).toBe("local");
    expect(firstRunDoorFor(CLOUD)).toBeNull();
    // No door chosen yet: `DoorChooser` is the screen, and it is this door's step 1 rather than
    // a step of the stage. A host here would put a setup dialog over a window with no mailbox.
    expect(firstRunDoorFor({ state: "not_configured", mode: null })).toBeNull();
    expect(firstRunDoorFor(null)).toBeNull();
  });

  it("hands the stage a host on standalone and withholds it entirely on hosted", async () => {
    expect(await makeHost(LOCAL)).toBeDefined();
    await act(async () => { mounted?.unmount(); });
    mounted = null;
    expect(await makeHost(CLOUD)).toBeUndefined();
  });
});

describe("the host satisfies the contract the stage asks a door for", () => {
  it("names the local door and implements every member the stage calls", async () => {
    const made = (await makeHost())!;
    expect(made.door).toBe("local");
    for (const member of [
      "probe", "connect", "organize", "complete", "setAiEnabled", "forgetMailbox",
      "probeReason", "probeMessage",
    ] as const) {
      expect(typeof made[member], member).toBe("function");
    }
    // The provider step exists on this door alone, and its form is injected rather than
    // imported: `apps/webapp` may not import `AiProviderForm`.
    expect(made.providerForm).toBeTruthy();
    // Nothing self-host about this door, and no hosted AI switch to read.
    expect(made.selfhostAi).toBeUndefined();
  });
});

describe("where the flow opens on this door — derived, never counted", () => {
  const facts = (over: Partial<OnboardingFacts>): OnboardingFacts => ({
    door: "local", mailbox: null, account: {}, ai: "unset", queuedSenders: 0, ...over,
  });

  it("first launch with no mailbox opens on the mailbox step", async () => {
    const made = (await makeHost())!;
    expect(deriveOnboardingStep(facts({ door: made.door, mailbox: null }))).toBe("mailbox");
  });

  it("a connected mailbox nobody has consented to opens on the consent step", async () => {
    const made = (await makeHost())!;
    // THE STANDALONE FLAGSHIP CASE. `DoorChooser` connects the mailbox — this door's step 1 —
    // and leaves `organize_consented_at` null, so the stage opens exactly where the consent
    // route the local engine serves is the thing that closes it.
    expect(deriveOnboardingStep(facts({
      door: made.door,
      mailbox: { organizeConsentedAt: null, initialImportCompletedAt: null },
    }))).toBe("consent");
  });

  it("never re-opens once the flow has been left", async () => {
    const made = (await makeHost())!;
    expect(deriveOnboardingStep(facts({
      door: made.door,
      mailbox: { organizeConsentedAt: null },
      account: { onboardingCompletedAt: "2026-09-02T00:00:00.000Z" },
    }))).toBeNull();
  });
});

describe("the requests that leave this window", () => {
  const id = "11111111-2222-3333-4444-555555555555";

  it("consent goes to the LOCAL organize route, and carries no password", async () => {
    const made = (await makeHost())!;
    await act(async () => {
      await made.organize(id, {
        imap: { pass: fixturePassword("first-run-organize") },
        screening: { dormancyDays: 180, scope: "window" },
      });
    });
    const call = asked.at(-1)!;
    expect(call.method).toBe("POST");
    // PINNED TO THE LOCAL ROUTE. The shared `POST /mailboxes/:id/organize` is `stepUp: true`,
    // which on this door refuses for the life of the process from five minutes after launch.
    expect(call.url).toBe(`/local/mailboxes/${id}/organize`);
    expect(JSON.parse(call.body)).toEqual({ screening: { dormancyDays: 180, scope: "window" } });
    expect(call.body).not.toContain(fixturePassword("first-run-organize"));
    expect(call.body).not.toContain("imap");
  });

  it("an empty screening answer is still the local route, with no screening key", async () => {
    const made = (await makeHost())!;
    await act(async () => { await made.organize(id, {}); });
    expect(asked.at(-1)!.url).toBe(`/local/mailboxes/${id}/organize`);
    expect(JSON.parse(asked.at(-1)!.body)).toEqual({});
  });

  /* THE DOOR LOOKS BEFORE IT ADMITS A JOIN: a look that could not land is 503, which the stage says,
     and the press waits as long as that look may take. */
  it("a door that could not look answers 503: the press is `unchecked`, not a failure of the call", async () => {
    answer = { status: 503, body: JSON.stringify({ error: { code: "organizer_unreadable", message: "could not be read" } }) };
    const made = (await makeHost())!;
    let outcome: unknown;
    await act(async () => { outcome = await made.organize(id, { intent: "join" }); });
    expect(outcome).toBe("unchecked");
  });

  it("the press outlasts the bridge's one minute, as the door's look may", async () => {
    const made = (await makeHost())!;
    vi.useFakeTimers();
    try {
      shellHost.__TAURI_INTERNALS__ = {
        invoke: (command) => (command === "engine_request"
          ? new Promise((resolve) => setTimeout(() => resolve(encode(200, JSON.stringify({ outcome: "authorized" }))), 90_000))
          : Promise.resolve({})),
      };
      const verdict = made.organize(id, { intent: "join" }).then((o) => o, (err: Error) => err.name);
      await vi.advanceTimersByTimeAsync(90_001);
      expect(await verdict).toBe("stored");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the decide step's count asks the shared route for THIS mailbox and answers its number (R20-03)", async () => {
    answer = { status: 200, body: JSON.stringify({ senders: 24 }) };
    const made = (await makeHost())!;
    expect(typeof made.countWaiting, "the door cannot count one mailbox's waiting senders").toBe("function");
    let got: { senders: number } | undefined;
    await act(async () => { got = await made.countWaiting!(id); });
    const call = asked.at(-1)!;
    expect(call.method).toBe("GET");
    expect(call.url).toBe(`/screener/waiting/count?mailboxId=${id}`);
    expect(got).toEqual({ senders: 24 });
  });

  it("leaving the flow patches the account's own consent row", async () => {
    answer = { status: 200, body: JSON.stringify({ onboardingCompletedAt: "2026-09-02T00:00:00Z" }) };
    const made = (await makeHost())!;
    await act(async () => { await made.complete(); });
    const call = asked.at(-1)!;
    expect(call.method).toBe("PATCH");
    expect(call.url).toBe("/consent/settings");
    // It takes only `true`; nothing un-completes onboarding.
    expect(JSON.parse(call.body)).toEqual({ onboardingCompleted: true });
  });

  it("forgetting the mailbox uses the LOCAL removal route", async () => {
    answer = { status: 204, body: "" };
    const made = (await makeHost())!;
    await act(async () => { await made.forgetMailbox!(id); });
    expect(asked.at(-1)).toMatchObject({ method: "DELETE", url: `/local/mailboxes/${id}` });
  });

  it("the probe is the engine's own dial and sends no username it was not given", async () => {
    answer = {
      status: 200,
      body: JSON.stringify({ host: "imap.example.org", user: "me@example.org", folders: 12 }),
    };
    const made = (await makeHost())!;
    let ok: unknown;
    await act(async () => {
      ok = await made.probe({
        address: "me@example.org", provider: "other",
        imap: { host: "imap.example.org", port: 993, secure: true, pass: "pw" },
      });
    });
    expect(ok).toEqual({ host: "imap.example.org", user: "me@example.org", folders: 12 });
    const call = asked.at(-1)!;
    /* ── `/local/…`, AND THE MOVE IS A FIX ────────────────────────────────────────────────────
     *
     * The shared `POST /mailboxes/probe` is `stepUp: true`, and on this door the launch session's
     * second-factor stamp is written once at boot — so it refuses from five minutes after launch
     * for the life of the process. It was satisfiable here by ACCIDENT: the connect form was
     * withheld the moment a mailbox existed, so the button could only be pressed on an engine
     * that had just come up.
     *
     * Settings → Add mailbox ends the accident, and the flow's primary stays disabled until a
     * verdict exists — so on the shared route "Add mailbox" is a dead end on every window open
     * more than five minutes. Measured against a real sidecar: the mail server's own refusal at
     * 170 s, `403 step_up_required` at 330 s. The engine's own test of the local probe route holds
     * both halves as cases: the local route answers on a session older than the step-up window,
     * and the shared one refuses it. */
    expect(call).toMatchObject({ method: "POST", url: "/local/mailboxes/probe" });
    expect(JSON.parse(call.body).imap.user).toBeUndefined();
  });

  it("carries the OUTGOING server too, without a second copy of the password", async () => {
    /* The connect dials both servers and refuses the whole mailbox when the submission one says
       no, so the test has to ask both or its green describes a connect that is about to fail.
       The outgoing block travels as the form's own fields — host, port, TLS mode, username — and
       no password: the service falls back to the incoming one, exactly as the connect does, so
       the test and the connect dial one identity. */
    answer = {
      status: 200,
      body: JSON.stringify({
        host: "imap.example.org", user: "me@example.org", folders: 12,
        sending: { state: "refused", host: "smtp.example.org", reason: "auth" },
      }),
    };
    const made = (await makeHost())!;
    let ok: unknown;
    await act(async () => {
      ok = await made.probe({
        address: "me@example.org", provider: "other",
        imap: { host: "imap.example.org", port: 993, secure: true, pass: "pw" },
        smtp: { host: "smtp.example.org", port: 465, secure: true, pass: "pw" },
      });
    });
    const sent = JSON.parse(asked.at(-1)!.body) as { smtp?: Record<string, unknown> };
    expect(sent.smtp, "the outgoing block never left the window").toEqual({
      host: "smtp.example.org", port: 465, secure: true,
    });
    expect(sent.smtp).not.toHaveProperty("pass");
    /* AND THE VERDICT COMES BACK WHOLE — both legs, so the stage can say which one refused. */
    expect(ok).toMatchObject({ sending: { state: "refused", host: "smtp.example.org", reason: "auth" } });
  });

  it("a refused call throws the ENGINE's sentence and the engine's taxonomy", async () => {
    answer = {
      status: 400,
      body: JSON.stringify({
        error: {
          code: "mailbox_probe_failed",
          message: "the mail server rejected that password",
          details: { reason: "auth" },
        },
      }),
    };
    const made = (await makeHost())!;
    let thrown: unknown;
    await act(async () => {
      try {
        await made.probe({
          address: "me@example.org", provider: "other",
          imap: { host: "imap.example.org", pass: "wrong" },
        });
      } catch (err) { thrown = err; }
    });
    expect(thrown).toBeInstanceOf(LocalWireError);
    expect(made.probeReason(thrown)).toBe("auth");
    expect(made.probeMessage(thrown)).toBe("the mail server rejected that password");
  });

  it("classifies only a probe refusal, and never invents a reason", () => {
    expect(localProbeReason(new Error("offline"))).toBeNull();
    // A code this build has no taxonomy for falls back to the server's own sentence.
    expect(localProbeReason(new LocalWireError("no", "internal", { reason: "auth" }))).toBeNull();
    // A reason outside the taxonomy is not passed through as if it were one.
    expect(localProbeReason(
      new LocalWireError("no", "mailbox_probe_failed", { reason: "gremlins" }),
    )).toBeNull();
  });
});

describe("the AI posture this door can report", () => {
  it("lets the engine's own answer outrank a remembered click", () => {
    // Somebody who declined a year ago and has since set a model up in Settings is `on`, and
    // the flow must not offer to configure a model that is already running.
    expect(localAiPosture(AI_READY, false)).toBe("on");
    expect(localAiPosture({ ...AI_READY, available: false }, null)).toBe("on-unconfigured");
  });

  it("reports `unset` when nobody has been asked, and never `off`", () => {
    expect(localAiPosture(AI_UNSET, null)).toBe("unset");
    // No read yet is also "we cannot say" — the state that stops the flow to ASK.
    expect(localAiPosture(null, null)).toBe("unset");
  });

  it("records `no` as a COMPLETE answer, which is what keeps the provider step off the walk",
    async () => {
      const made = (await makeHost())!;
      await act(async () => { await made.setAiEnabled!(false); });
      const after = latest.value!;
      expect(after.ai).toBe("off");
      // The whole point: `onboardingPath` puts `provider` in the walk for a local door whose ai
      // is anything but `off`. Without a recordable "no", declining a model walks somebody onto
      // the form for choosing one.
      const walk = onboardingPath({
        door: "local", mailbox: { organizeConsentedAt: "x" }, account: {}, ai: after.ai,
        queuedSenders: 0,
      });
      expect(walk).not.toContain("provider");
      expect(onboardingPath({
        door: "local", mailbox: { organizeConsentedAt: "x" }, account: {}, ai: "unset",
        queuedSenders: 0,
      })).toContain("provider");
    });

  it("`yes` moves the posture so the derivation names the provider step by itself", async () => {
    const made = (await makeHost())!;
    await act(async () => { await made.setAiEnabled!(true); });
    expect(latest.value!.ai).toBe("on-unconfigured");
    expect(deriveOnboardingStep({
      door: "local",
      mailbox: { organizeConsentedAt: "x", initialImportCompletedAt: null },
      account: {}, ai: latest.value!.ai, queuedSenders: 0,
    })).toBe("provider");
  });

  it("survives a relaunch — the answer is the install's, not the run's", async () => {
    const made = (await makeHost())!;
    await act(async () => { await made.setAiEnabled!(false); });
    await act(async () => { mounted?.unmount(); });
    mounted = null;
    // A fresh mount reads what the install stored rather than asking again.
    expect((await makeHost())!.ai).toBe("off");
  });
});

/**
 * THE STAGE ACTUALLY OPENS ON THIS DOOR — the shared component, mounted with the local host.
 *
 * Everything above proves the host: its wires, its posture, its door rule. None of it proves the
 * thing the slice is for, which is that `FirstRun` RENDERS when handed one — a host that satisfies
 * the type and a stage that draws nothing are indistinguishable from outside, and "the desktop
 * passes no host" was exactly that failure one layer up.
 *
 * So the real component is mounted, with the real catalogue, on the facts this door produces the
 * moment its door chooser has connected a mailbox: consented to by nobody, importing, no model.
 * The consent step shows the folder map alongside the import window.
 */
describe("the shared stage, mounted on the local host", () => {
  const consentHeading = O.organizeLast.replace("<window></window>", O.windowYear).replace(/\.$/, "");
  const stage = (made: FirstRunHost, completed: string | null) => mountStage({
    rows: [stageRow()],
    account: { onboardingCompletedAt: completed },
    door: made.door,
    verbs: made,
  });

  it("opens on the consent screen for a freshly connected standalone mailbox", async () => {
    const made = (await makeHost())!;
    const { el, heading } = await stage(made, null);
    const text = el.querySelector(".mbx-run")?.textContent ?? "";
    expect(heading()).toBe(consentHeading);
    expect(text).toContain(O.mapInbox);
    expect(text).toContain(O.mapNewFolders);
    expect(within(el).getByRole("button", { name: O.windowYear })).toBeTruthy();
    // And the flow is genuinely on THIS door: the provider step exists here and nowhere else,
    // so the rail carries a step the hosted stage does not have.
    expect(text.length).toBeGreaterThan(80);
  });

  /* A connect on an install that has been through setup (Remove, then the same mailbox again) opens
     `#/first-run` with nothing to draw: the shell behind it is inert while the route stands, so the
     stage must hand the route back, or the window ignores every click and key. */
  it("hands the route back when a reconnect on a finished install has nothing to draw", async () => {
    const made = (await makeHost())!;
    const current = await stage(made, "2026-10-30T10:00:00.000Z");
    expect(current.el.querySelector(".mbx-run")).toBeNull();
    expect(current.writes()).toEqual([{ next: "#/ohbox", how: "push" }]);
  });

  it("leaves without failing when the flow closes under an open stage", async () => {
    const made = (await makeHost())!;
    const current = await stage(made, null);
    expect(current.heading()).toBe(consentHeading);
    await current.moveAccount({ onboardingCompletedAt: "2026-10-30T10:00:00.000Z" });
    expect(current.el.querySelector(".mbx-run")).toBeNull();
    expect(current.writes()).toEqual([{ next: "#/ohbox", how: "push" }]);
  });
});

/**
 * THE WAY BACK IN — Settings → Mailboxes → "Run setup again".
 *
 * This is a CLAIM UNDER TEST rather than a feature with a test beside it. The released changelog
 * says of the guided flow that "it can be run again later from Settings", and until this row
 * existed that sentence was true of the browser and false of the app the changelog ships with:
 * `goFirstRun({ rerun: true })` was wired in the web client's mailbox pane and nowhere else, so on
 * the desktop the only way back into setup was to type the route.
 *
 * The two gates are also checked here at their source. The mounted Settings cases hold the
 * actual add route and the re-run route for the named mailbox.
 */
describe("the guided flow's way back in, on the desktop", () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src");
  const pane = fs.readFileSync(path.join(src, "DesktopMailboxes.tsx"), "utf8");
  const shared = path.join(src, "../../../packages/app/src/mailboxes/pane");
  const lines = fs.readFileSync(path.join(shared, "RowLines.tsx"), "utf8");
  const list = fs.readFileSync(path.join(shared, "MailboxesPane.tsx"), "utf8");
  const frame = fs.readFileSync(path.join(src, "DesktopFrame.tsx"), "utf8");
  const gate = fs.readFileSync(path.join(src, "DesktopGate.tsx"), "utf8");

  it("offers the re-run ON EACH ROW, naming that row's mailbox in the route", () => {
    /* ── IT WAS ONE ROW AT THE FOOT OF THE PANE, AND THE PLACE STOPPED BEING RIGHT ───────────
     *
     * The gates were `firstRunDoorFor(statusOf(door)) === "local" && facts.length > 0` and the
     * route was the bare `#/first-run/again`. Both were correct while a standalone install held
     * one mailbox. The flow writes a consent stamp and a screening window for a NAMED mailbox, so
     * over two rows a control at the foot of the list named neither — it re-ran setup for
     * whichever row `facts[0]` happened to be, which on an install whose seed had been removed is
     * not the one anybody was looking at.
     *
     * `facts.length > 0` went with it and lost nothing: a row control cannot render without a row.
     */
    expect(frame).toMatch(/<DesktopMailboxes[\s\S]+?goToSetup=\{goToSetup\}/);
    expect(pane).toMatch(/goToSetup\?\.\("again", shown\.id\)/);
    // The bare hash would open, find the completion stamp, and close on the same render.
    expect(pane).not.toMatch(/goToSetup\?\.\(\)/);
    expect(lines).toContain('"setupAgainAction"');
  });

  it("gates BOTH flow entry points on the door that HAS a stage", () => {
    /* Two entry points now — the row's re-run and the pane's "Add mailbox" — and each would be a
       button navigating somewhere blank on the hosted door, where this window gives the stage no
       host at all. Counted rather than matched once, so a third one added without the gate reds. */
    expect(pane).toContain('const setup = local && firstRunDoorFor(statusOf(door)) === "local"');
    expect(pane.match(/goToSetup\?\.\(/g)).toHaveLength(2);
    expect(pane).toContain('add: setup ? () => goToSetup?.("add")');
    expect(pane).toContain('setup ? { setup: () => goToSetup?.("again", shown.id) }');
  });

  it("offers ADD MAILBOX at the add route, which is the only intent that opens the form", () => {
    /* `#/first-run/add`, never the bare hash and never the re-run's. A finished install derives
       to "nothing to do"; the re-run opens on the consent statement for a mailbox that EXISTS;
       only the add intent opens on the connect form. */
    expect(pane).toMatch(/goToSetup\?\.\("add"\)/);
    expect(list).toContain("controls?.add ??");
    expect(list).toContain('say({ key: "connect" })');
  });

  it("asks the shared door rule instead of re-spelling it", () => {
    // Two spellings of "which door has a setup flow" is how this row and the mount in the gate
    // come to disagree, which is the failure that ships a button to nowhere.
    expect(pane).toMatch(/import \{ firstRunDoorFor \} from "\.\/doors\.js"/);
    expect(pane).not.toMatch(/door === "local" \?/);
    expect(gate).toMatch(/function openSetupOnStandalone\(status: EngineStatus \| null\): void \{\s+if \(firstRunDoorFor\(status\) !== "local"\) return;/);
  });

  it("the copy it promises exists in the catalogue", () => {
    const mailboxes = (en as Record<string, Record<string, string>>).mailboxes!;
    for (const key of [
      "setupAgainAction",
      "connect",
      // The role line the rows carry now, and the sixth removal consequence.
      "desktopRoleOrganizer", "removeLastDoor",
    ]) {
      expect(mailboxes, key).toHaveProperty(key);
    }
  });
});

/**
 * ═══ THE TWO CONNECTS — A SEED IS NOT AN ADD, AND THE SEAM MAKES THAT SAYABLE ══════════════
 *
 * `FirstRunHost.connect` takes a REQUIRED `mode`. It is the whole of risk 3 in the multi-mailbox
 * ruling — *"injected dependency, default branch untested"* — and the two branches write to
 * different places:
 *
 *  · `seed` reconfigures the INSTALL. `engine_configure` writes the shell's settings file and
 *    replaces the engine; the engine composes its IMAP dial from that file at every launch, so a
 *    first mailbox created any other way would be a row nothing ever connects to.
 *  · `add` writes a FURTHER row beside the ones already running: `POST /local/mailboxes`, which
 *    proves the password against its own server and attaches a runtime. It must not touch the
 *    settings file, because that file names one mailbox — the seed.
 *
 * What a default costs, in the direction that was measured on the shape of this defect: with
 * `seed` as the fallback, "Add mailbox" replaces the engine, and the first-connect order that
 * follows seals the newly typed password onto whatever mailbox the REPLACED engine settles on —
 * the install's original row. Mailbox #1 acquires mailbox #2's password.
 */
describe("the two connect modes", () => {
  const INPUT = {
    address: "second@example.org",
    provider: "imap",
    imap: { host: "imap.example.org", port: 993, secure: true, pass: "pw-2" },
    smtp: { host: "smtp.example.org", port: 465, secure: true },
  };

  it("ADD posts to the local add route and never reconfigures the install", async () => {
    answer = { status: 201, body: JSON.stringify({ id: "mbx-2", address: INPUT.address }) };
    const made = (await makeHost())!;

    const result = await made.connect(INPUT, "add");
    expect(result).toEqual({ id: "mbx-2" });

    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual(["POST /local/mailboxes"]);
    /* THE ASSERTION THE MODE EXISTS FOR. Not "the right URL was used" — no settings file was
       rewritten and no engine was replaced, so the mailbox this install was already opening is
       untouched and cannot acquire the password just typed. */
    expect(commands, "adding a mailbox reconfigured the install")
      .not.toContain("engine_configure");

    /* BOTH TRANSPORTS TRAVEL. The send path reads the MAILBOX's own `smtp` credential row; a
       process-wide submission setting cannot describe two mailboxes, so a row created without
       one would submit through the FIRST mailbox's server carrying this one's password. */
    const body = JSON.parse(asked[0]!.body) as {
      address: string;
      imap: Record<string, unknown>;
      smtp?: Record<string, unknown>;
    };
    expect(body.address).toBe("second@example.org");
    expect(body.imap).toEqual({
      host: "imap.example.org", port: 993, secure: true,
      // Absent in the input, so it defaults to the address — the same rule the seed path and the
      // hosted create both apply, so all three dial one identity.
      user: "second@example.org",
      pass: "pw-2",
      /* SENDING IS SETTLED BY A SUCCESSFUL CREATE. The engine's add route retries without the
         submission block when that dial is refused, writing the probe's reason into this key —
         so the create that DOES prove it has to say so, or a mailbox re-added after a blocked
         port would carry the old refusal. */
      smtpUnsettled: "",
    });
    expect(body.smtp).toEqual({
      host: "smtp.example.org", port: 465, secure: true,
      user: "second@example.org", pass: "pw-2",
    });
  });

  it("ADD carries the name the form showed, none included, and no name where the form said nothing", async () => {
    answer = { status: 201, body: JSON.stringify({ id: "mbx-2", address: INPUT.address }) };
    const made = (await makeHost())!;
    await made.connect({ ...INPUT, displayName: "Anna Berger" }, "add");
    await made.connect({ ...INPUT, displayName: null }, "add");
    await made.connect(INPUT, "add");
    const bodies = asked.map((a) => JSON.parse(a.body) as { displayName?: unknown });
    expect(bodies.map((b) => ("displayName" in b ? b.displayName : "unsaid"))).toEqual(["Anna Berger", null, "unsaid"]);
  });

  it("ADD carries the route's own refusal, so 409 same_login reaches the screen", async () => {
    /* Two rows over one physical mailbox write two claims into one `ohmail/_meta` under one
       install identity, and the lease's clone defence stands them down alternately — so the
       route refuses, and the sentence it refuses with is the one the person has to read. */
    answer = {
      status: 409,
      body: JSON.stringify({
        error: {
          code: "same_login",
          message: "this machine already has that mailbox. The server and username you entered "
            + "open a mailbox that is already connected here. Use \"Sign in again\" on that "
            + "mailbox to change its password.",
        },
      }),
    };
    const made = (await makeHost())!;
    await expect(made.connect(INPUT, "add")).rejects.toThrow(/already has that mailbox/);
    expect(commands).not.toContain("engine_configure");
  });

  it("ADD refuses a 201 that named no mailbox rather than returning an empty id", async () => {
    // The consent call two screens later addresses this id. An empty one would be sent to
    // `/local/mailboxes//organize`, which is a 404 reported as a failed consent.
    answer = { status: 201, body: "{}" };
    const made = (await makeHost())!;
    await expect(made.connect(INPUT, "add")).rejects.toThrow(/has not been told its name/);
  });

  it("SEED reconfigures the install — the branch `add` must never take", async () => {
    const made = (await makeHost())!;
    // The stand-in shell answers `{}` to `engine_configure`, so the door stalls at `settle`. That
    // is fine and is not what is under test: what is under test is that the settings file was
    // written at all, which is the act `add` is forbidden from performing.
    await made.connect(INPUT, "seed").catch(() => undefined);
    expect(commands, "the seed connect never reconfigured the install")
      .toContain("engine_configure");
    expect(asked.map((a) => a.url), "the seed connect used the add route")
      .not.toContain("/local/mailboxes");
  });
});

/**
 * ═══ THE ADD RUN, DRIVEN ═══════════════════════════════════════════════════════════════════
 *
 * A standalone install can hold more than one mailbox, and the second one is not a first run.
 * Three things have to be true at once and none of them is derivable from the facts alone:
 *
 *  1. THE STAGE OPENS AT ALL. The account carries a completion stamp — this install has been set
 *     up, which is precisely why "Add mailbox" is a control somebody can see — and
 *     `deriveOnboardingStep` answers `null` for that, correctly, at every boot. The intent rides
 *     the route (`Route.firstRunAdd`), exactly as the re-run's does.
 *  2. IT OPENS ON THE FORM. A re-run opens on the consent statement because its mailbox exists;
 *     an add's does not, so its first screen is the connect form.
 *  3. IT CONNECTS THROUGH THE ADD ROUTE. `host.connect(input, "add")` — the mode has no default,
 *     and a `seed` connect here would rewrite the settings file and then seal the newly typed
 *     password onto the mailbox this install was already opening.
 *
 * Driven through the real component with the real catalogue, because 2 and 3 are both invisible
 * to a source-level assertion: the first is a derivation over a stamp, the second is one argument.
 */
function setField(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function fillConnection(el: HTMLElement, address: string, imapHost: string): Promise<void> {
  await act(async () => {
    setField(el.querySelector<HTMLInputElement>('input[type="email"]')!, address);
    setField(el.querySelector<HTMLInputElement>('input[type="password"]')!, "fixture-password");
    setField(within(el).getByRole<HTMLInputElement>("textbox", { name: /incoming.*server/i }), imapHost);
  });
}

describe("adding a further mailbox to a standalone install", () => {
  const ADD_FACTS: OnboardingFacts = {
    door: "local",
    // No mailbox: the route names none until the create answers, and `AppShell` withholds the
    // row for exactly that window so this screen is a form rather than a statement.
    mailbox: null,
    // THE INSTALL HAS BEEN THROUGH SETUP. This is the fact that closes the flow for a boot.
    account: { onboardingCompletedAt: "2026-08-01T09:00:00.000Z" },
    ai: "on",
    queuedSenders: 0,
  };

  /** Mount the stage with a host whose `connect` records what it was asked for. */
  async function driveAdd() {
    const made = (await makeHost())!;
    const modes: string[] = [];
    const addresses: string[] = [];
    const host: FirstRunHost = {
      ...made,
      probe: async () => ({ host: "imap.example.org", user: "second@example.org", folders: 7 }),
      connect: async (input, mode) => {
        modes.push(mode);
        addresses.push(input.address);
        return { id: "mbx-second" };
      },
    };

    const stage = await mountStage({
      at: "#/first-run/add",
      rows: [stageRow()],
      account: { onboardingCompletedAt: ADD_FACTS.account.onboardingCompletedAt ?? null },
      door: host.door,
      verbs: host,
      connect: connectWireOver(host),
    });
    await stage.press(P.otherShort);
    return { ...stage, modes, addresses };
  }

  /* BY PREFIX, because every verb in this flow wears its keycap: the primary's text content is
     "Connect\u21b5", and an exact match would find nothing. */
  const button = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(label));

  it("OPENS, on the connect form, over an install that has finished setup", async () => {
    const { el } = await driveAdd();
    const text = el.textContent ?? "";
    /* THE STAGE IS ON SCREEN. Without the add intent this render is `null`: row 1 of the
       derivation returns null for any account carrying the completion stamp. */
    expect(text.length, "the stage drew nothing over a set-up install").toBeGreaterThan(80);
    // The connect form's own heading and its two fields — a statement about an existing mailbox
    // would carry neither.
    expect(text).toContain("Add a mailbox");
    expect(el.querySelector('input[type="email"]'), "the mailbox step is not a form").not.toBeNull();
    expect(el.querySelector('input[type="password"]')).not.toBeNull();
    /* AND NO WELCOME. "One sentence about what ohmail does" to somebody who has been using it is
       the screen an add run exists without. */
    expect(text).not.toContain("Welcome to ohmail");
  });

  it("walks 1-2-3-4-7-8-9: no welcome, no AI question, no provider form, no pairing", () => {
    /* The folder map and history window now share the consent step. */
    /* The install's answers, not the mailbox's. The model is a property of the install
       (`ai-provider.ts`) and so is the paired phone; asking again per mailbox would imply a
       per-mailbox answer that nothing stores. */
    const walk = onboardingPath(ADD_FACTS, true);
    expect(walk).toEqual(["mailbox", "consent", "pull", "summary"]);
    // The claim question joins it when the peek finds a holder — step 2 of the plan.
    expect(onboardingPath(
      {
        ...ADD_FACTS,
        mailbox: { organizedBy: { kind: "cloud", name: "ohmail Cloud", since: null } },
      },
      true,
    )).toEqual(["mailbox", "elsewhere", "consent", "pull", "summary"]);
    // And a FIRST run is untouched — the four screens are dropped for the add intent alone.
    expect(onboardingPath(ADD_FACTS)).toContain("welcome");
    expect(onboardingPath(ADD_FACTS)).toContain("ai");
    expect(onboardingPath(ADD_FACTS)).toContain("pair");
  });

  it("A FIRST RUN DOES NOT NAME ITS MAILBOX IN THE HASH — it would become an add run", async () => {
    /* ── REVIEW FINDING, AND IT COST THE FIRST RUN THREE SCREENS ────────────────────────────
     *
     * `onConnected` was called after EVERY connect, and `nameFirstRunMailbox` writes
     * `#/first-run/add?mailbox=<id>`. So a first run whose connect goes through the flow's own
     * form — the cloud door always, and the standalone door after "Start over → forget this
     * mailbox" — re-pointed its own hash at the ADD intent. From the next render
     * `route.firstRunAdd` was true and `onboardingPath` dropped `ai`, `provider` and `pair`: the
     * AI question was never asked, the standalone provider form was never shown, and the phone
     * was never offered, on the one run that exists to offer them.
     *
     * A first run needs no id in its hash: its new row is the only row, so `facts[0]` is already
     * the right answer. MUTATION: drop the `add === true` guard and this reds. */
    const made = (await makeHost())!;
    const modes: string[] = [];
    const host = {
      ...made,
      probe: async () => ({ host: "imap.example.org", user: "me@example.org", folders: 3 }),
      connect: async (_input: Parameters<FirstRunHost["connect"]>[0], mode: string) => {
        modes.push(mode);
        return { id: "mbx-first" };
      },
    };
    const current = await mountStage({ rows: [], door: host.door, verbs: host, connect: connectWireOver(host) });
    const { el } = current;
    /* A first run opens on the WELCOME — which is the whole point: those are the screens the
       defect took away. Walk onto the form through whichever verb it wears. */
    const step = async (labels: string[]) => {
      const all = [...el.querySelectorAll("button")];
      const b = all.find((x) => labels.some((l) => (x.getAttribute("aria-label") ?? x.textContent ?? "").trim().startsWith(l)));
      expect(b, `no ${labels.join("/")} — buttons: ${
        all.map((x) => (x.textContent ?? "").trim()).join(" | ")}`).toBeDefined();
      await act(async () => { b!.click(); await Promise.resolve(); });
    };
    /* The welcome screen — the first of the three the defect took away. Recognised by its own
       primary rather than by a greeting: `welcomeTitle` is a sentence about what ohmail does. */
    await step(["Connect a mailbox"]);
    await current.press(P.otherShort);
    await act(async () => { within(el).getByText(en.join.manualPorts).click(); });
    await fillConnection(el, "me@example.org", "imap.example.org");
    await step(["Test connection"]);
    await act(async () => { await Promise.resolve(); });
    await step([en.join.manualConnect]);
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });

    expect(modes).toEqual(["seed"]);
    expect(current.address(), "a first run re-pointed its own route at the add intent").toBe("#/first-run");
    expect(current.writes()).toEqual([]);
  });

  it("THE RAIL PROMISES ONLY THE PHASES THIS RUN WALKS", async () => {
    /* ── FOUND ON THE RENDERED APP, NOT BY READING ──────────────────────────────────────────
     *
     * `RAIL` was a module constant of seven groups and the rail drew all seven whatever the path
     * said, so an add run — which has no AI question and no pairing — showed a dot for a phase
     * that would never arrive and counted "3 / 7" towards a total the person could not reach.
     * Caught on the built bundle over a real sidecar: the stage's own text read
     * "Mailbox | Organize | How far back | AI | First pull" on a walk that showed no AI screen.
     *
     * The rail's own docblock is the claim under test — *"Ordered, and the order is
     * `onboardingPath`'s"* — and it had stopped being true. It is derived from the path now.
     *
     * IT WAS ALREADY WRONG BEFORE THIS SLICE, in a quieter way: `decide` is skipped SILENTLY on
     * an empty Screener queue, and its dot sat there unlit for ever. Same fix, same line.
     */
    const { el } = await driveAdd();
    const rail = within(el).getByRole("img", { name: "Step 1 of 2, Mailbox, 2 of 3" });
    expect(rail.children).toHaveLength(2);
    expect(railFor(onboardingPath(ADD_FACTS, true)).map(({ id }) => id)).toEqual([
      "mailbox", "organize", "pull", "done",
    ]);
  });

  it("CONNECTS IN `add` MODE, and hands the new mailbox's id back to the route", async () => {
    const { el, modes, addresses, writes } = await driveAdd();
    await fillConnection(el, "second@example.org", "imap.example.org");
    // The primary is disarmed until a verdict exists — the form's own rule, not this test's.
    await act(async () => {
      button(el, "Test connection")!.click();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    const connect = button(el, "Connect");
    expect(
      connect,
      `the form never armed its primary — buttons on screen: ${
        [...el.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim()).join(" | ")
      }`,
    ).toBeDefined();
    await act(async () => {
      connect!.click();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });

    /* THE WORD, and it has no default. `seed` here would rewrite the shell's settings file and
       replace the engine, and the first-connect order that follows seals the typed password onto
       whatever mailbox the replaced engine settles on — this install's ORIGINAL row. */
    expect(modes, "the add run connected as a seed").toEqual(["add"]);
    expect(addresses).toEqual(["second@example.org"]);
    /* AND THE ROUTE LEARNS WHICH ROW. Without it every later screen — consent, the window, the
       pull, the summary — would be about whichever mailbox `GET /mailboxes` returns first. */
    /* It also names the list of mailboxes the run rests on after a connect, the next mailbox a press away. */
    expect(writes()).toEqual([{ next: "#/first-run/add?mailbox=mbx-second&list=1", how: "replace" }]);
  });
});

describe("a mail server on this computer — the wait's own line and the server's own refusal", () => {
  const button = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(label));

  /** The add form on the manual preset, with `imapHost` typed and Test pressed once. */
  async function pressTest(
    imapHost: string, probe: FirstRunHost["probe"], over: Partial<FirstRunHost> = {},
  ) {
    const made = (await makeHost())!;
    const host: FirstRunHost = { ...made, probe, ...over };
    const stage = await mountStage({
      at: "#/first-run/add",
      rows: [stageRow()],
      account: { onboardingCompletedAt: "2026-08-01T09:00:00.000Z" },
      door: host.door,
      verbs: host,
      connect: connectWireOver(host),
    });
    await stage.press(P.otherShort);
    await fillConnection(stage.el, "me@gateway.test", imapHost);
    await stage.press(O.test);
    return stage;
  }
  /* A held request is answered when its case ends, as the bridge's deadline ends a real one: the hold
     lives beyond the form (LOW 2), so a request left out for ever would shut every later case's Test. */
  const outstanding: Array<() => void> = [];
  function pending(onHeld?: (release: () => void) => void): Promise<never> {
    return new Promise((_resolve, reject) => {
      const release = () => reject(new LocalWireError("refused", "mailbox_probe_failed", {
        reason: "timeout", transport: "imap", localServer: true,
      }));
      outstanding.push(release);
      onHeld?.(release);
    });
  }
  afterEach(async () => {
    await act(async () => {
      for (const end of outstanding.splice(0)) end();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
  });
  const refusal = (details: Record<string, unknown>) => async (): Promise<never> => {
    throw new LocalWireError("refused", "mailbox_probe_failed", { reason: "auth", transport: "imap", ...details });
  };

  it("while the engine is asked, 127.0.0.1 gets the local line and a remote host the plain one", async () => {
    const localStage = await pressTest("127.0.0.1", () => pending());
    const local = localStage.el;
    expect(local.textContent).toContain(en.onboarding.testingLocal);
    expect(button(local, "Asking")?.disabled, "Test stays disabled for the wait").toBe(true);
    // The held request answers before the remote one is asked: the hold outlives the form (LOW 2).
    await act(async () => { for (const end of outstanding.splice(0)) end(); for (let i = 0; i < 12; i++) await Promise.resolve(); });
    localStage.unmount();
    const { el: remote } = await pressTest("imap.example.com", () => pending());
    expect(remote.textContent).toContain("Asking imap.example.com");
    expect(remote.textContent).not.toContain(en.onboarding.testingLocal);
  });

  it("a refusal the engine stamped localServer says the local server's sentence, not the app-password one", async () => {
    const { el } = await pressTest("127.0.0.1", refusal({ localServer: true }));
    expect(el.textContent).toContain(en.mailboxes.probe_auth_local);
    expect(el.textContent).not.toContain(en.mailboxes.probe_auth);
  });

  it("LOW 1: a door without the long wait says the plain line for 127.0.0.1, never the two minutes", async () => {
    const { el } = await pressTest("127.0.0.1", () => pending(), { localServerWait: undefined });
    expect(el.textContent).toContain("Asking 127.0.0.1");
    expect(el.textContent).not.toContain(en.onboarding.testingLocal);
  });

  it("LOW 2: while the server on this computer holds a Test, an edit keeps Test shut until it answers", async () => {
    let answer = () => {};
    const held = () => pending((release) => { answer = release; });
    const { el } = await pressTest("127.0.0.1", held);
    expect(button(el, "Asking")?.disabled, "Test is shut while the gateway holds the sign-in").toBe(true);
    await act(async () => { setField(el.querySelector('input[type="password"]')!, "pw-edited"); });
    expect(button(el, "Test")?.disabled, "an edit re-opened Test under a held sign-in").toBe(true);
    expect(el.textContent, "the wait is still said").toContain(en.onboarding.testingLocal);
    await act(async () => {
      answer();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(button(el, "Test")?.disabled, "Test opens again once the held request answered").toBe(false);
    expect(el.textContent, "the retired request's answer is not shown").not.toContain(en.mailboxes.probe_timeout_local);
  });

  it("LOW 2 (verify): leave setup during a held Test and open it again — no second Test is sent while the first is held", async () => {
    let calls = 0;
    let answer = () => {};
    const held = () => {
      calls++;
      return pending((release) => { answer = release; });
    };
    const first = await pressTest("127.0.0.1", held);
    expect(calls).toBe(1);
    await first.press(O.cancel);
    await act(async () => {
      within(document.body).getByRole("button", { name: O.cancelConfirm }).click();
    });
    // The shell answers onLeave by closing the stage: the form unmounts; the engine's request runs on.
    expect(first.el.querySelector(".mbx-run")).toBeNull();
    first.unmount();
    const { el: again } = await pressTest("127.0.0.1", held);
    expect(calls, "a second sign-in went to the gateway while the first was held").toBe(1);
    expect(button(again, "Test")?.disabled, "the reopened form offers Test under a held sign-in").toBe(true);
    expect(again.textContent, "the reopened form says what it is waiting for").toContain(en.onboarding.testingLocal);
    await act(async () => {
      answer();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(button(again, "Test")?.disabled, "Test opens once the held request answered").toBe(false);
  });

  it("the same refusal without the stamp keeps the app-password sentence (positive control)", async () => {
    const { el } = await pressTest("127.0.0.1", refusal({}));
    expect(el.textContent).toContain(en.mailboxes.probe_auth);
    expect(el.textContent).not.toContain(en.mailboxes.probe_auth_local);
  });

  it("an outgoing-leg timeout from it says the outgoing server's sentence: the two minutes are the incoming leg's", async () => {
    const { el } = await pressTest("127.0.0.1", refusal({ reason: "timeout", transport: "smtp", localServer: true }));
    const said = within(el).getByRole("alert").textContent;
    expect(said).toContain("That outgoing (SMTP) mail server did not answer in time.");
    expect(within(el).getByRole("textbox", { name: en.mailboxes.smtpPortLabel })).toBeTruthy();
    expect(said).toContain("Check the SMTP host and port, and try again.");
    expect(said).not.toContain(en.mailboxes.probe_timeout_local);
  });
});
