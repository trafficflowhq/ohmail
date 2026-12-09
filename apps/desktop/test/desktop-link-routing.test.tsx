/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { TextProvider } from "@ohmail/app/text";

import en from "../../webapp/messages/en.json";
/* THE SENTENCE FROM THE TABLE THAT HOLDS IT, never a literal: a copy edit must move this
   case with it rather than leave it asserting a sentence nobody renders. */
import { DOOR_COPY } from "../src/door-copy.js";

/**
 * ═══ A PAIRING LINK PASTED INTO THE SELF-HOSTED DOOR'S ADDRESS FIELD ═══════════════════════
 *
 * Both doors ask for "an address", and the link somebody is holding came from the other
 * computer's Settings → Devices — so pasting it into the wrong field is the ordinary mistake, not
 * an exotic one.
 *
 * Left alone it is answered by the SELF-HOSTED door's refusals, which are about self-hosting. The
 * worst of them tells a person to put a root certificate in a folder: advice that cannot help with
 * a pairing link, and which reads as a configuration problem with a server they may not have.
 *
 * ── WHY THIS IS A RENDER TEST AND NOT A SOURCE READ ────────────────────────────────────────
 *
 * It was written first as a source read — assert the routing appears before the dial, assert the
 * strings are there — and that guard COULD NOT FIRE. Disabling the branch with `false &&` left
 * every asserted string in place and the test stayed green, which is a guard measuring text while
 * claiming to measure behaviour. So it drives the real component: paste the link, press the
 * button, and look at what is on screen and at what left the window.
 *
 * ── ZERO FETCHES IS HALF THE CLAIM ─────────────────────────────────────────────────────────
 *
 * `hostLinkProblem` parses and opens nothing, so a link recognised here costs no connection at
 * all — nothing is configured and the previous door's mirror is untouched. Letting the self-host
 * path take it would have replaced the engine to prove an address that was never a server, and
 * `enforceMirrorOwner` discards a mirror on exactly that. The shell here therefore THROWS on any
 * invocation: the test cannot pass if the window dialled.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
interface Host { __TAURI_INTERNALS__?: { invoke: Invoke } }
const host = globalThis as Host;

let root: Root | null = null;
let mount: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  mount?.remove();
  mount = null;
  delete host.__TAURI_INTERNALS__;
});

/** Every invocation is a failure here — see the header. */
function refusingShell(): { calls: string[] } {
  const calls: string[] = [];
  host.__TAURI_INTERNALS__ = {
    invoke: async (command, payload) => {
      calls.push(`${command} ${(payload as { url?: string } | undefined)?.url ?? ""}`.trim());
      throw new Error(`the window dialled: ${command}`);
    },
  };
  return { calls };
}

async function openServerDoor(): Promise<HTMLElement> {
  const { DoorChooser } = await import("../src/DoorChooser.js");
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages: en as never, timeZone: "Europe/Zurich",
        children: h(TextProvider, {
          locale: "en", messages: en, timeZone: "Europe/Zurich",
          children: h(DoorChooser, { start: "server", onEntered: () => {} }),
        }),
      }),
    );
  });
  return mount;
}

const type = async (el: HTMLElement, id: string, value: string): Promise<void> => {
  const field = el.querySelector<HTMLInputElement>(`#${id}`);
  if (!field) throw new Error(`no #${id} — found: ${[...el.querySelectorAll("input")].map((i) => i.id).join(", ")}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const submit = async (el: HTMLElement): Promise<void> => {
  const form = el.querySelector("form");
  if (!form) throw new Error("no form on the server door");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  /* One task after the press: every shell call is raced against its deadline, one promise step
     longer than a bare call, and a link proof takes several of them. */
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  /* Timer turns after the press, inside `act`: the answer lands only after the engine's reply AND
     the token hash, which Node computes off the main thread. */
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};

const PIN = "D".repeat(43);
const LINK = `https://192.168.1.24:8443/pair#k1.${PIN}.tok_pasted`;

describe("a pinned pairing link in the self-hosted address field", () => {
  /**
   * RE-DERIVED TWICE, and the second time is a return rather than a new claim. It asserted "the
   * paired door OPENS"; on 2026-09-15 that door could not be completed, so opening it was a dead
   * end and the case moved to the half that survived — the link is RECOGNISED before a dial. The
   * door completes now, so the pane is the right destination again. What never changed is what
   * the routing is FOR: recognising `k1.` before dialling, and never blaming a certificate for a
   * pairing link.
   */
  it("opens the paired door's pane, and dials nothing on the way", async () => {
    const shell = refusingShell();
    const el = await openServerDoor();
    /* The premise: we really are on the self-hosted door. */
    expect(el.textContent, "not on the self-hosted door").toContain("Your own server");

    await type(el, "server-origin", LINK);
    await type(el, "server-address", "mila@example.com");
    await submit(el);

    /* THE PANE, which is the paired door's own field for the link. */
    expect(el.querySelector("#host-link"), "the link was not recognised as a pairing link")
      .toBeTruthy();
    /* AND NOT THE OLD SENTENCE: a door that completes and still says it cannot is a false state. */
    expect(el.textContent).not.toContain(DOOR_COPY.doorHostUnavailable);
    /* NO CERTIFICATE ADVICE for a pairing link — the refusal this routing exists to prevent.
       SCOPED TO `.join-error`, and that scope is not a weakening: the self-hosted door's standing
       hint under its address field mentions a root certificate at rest, before anything has been
       typed, so a whole-screen read of those words only ever answered "did the window move". */
    expect(el.querySelector(".join-error")?.textContent ?? "",
      "the certificate advice was given for a pairing link").not.toMatch(/root certificate/i);
    /* ZERO FETCHES. The link is recognised in the window; nothing was configured, so the previous
       door's mirror is untouched — which is the whole reason the recognition precedes the dial. */
    expect(shell.calls, "the window dialled before recognising the link").toEqual([]);
  });

  /**
   * AN UNPINNED LINK IS LEFT ALONE, and that is the rule rather than a gap.
   *
   * `https://host/pair#<token>` on a real hostname is genuinely ambiguous — that is also what a
   * self-hosted origin looks like with a fragment — so capturing it would be a guess, and a guess
   * that takes somebody off the door they chose. `k1.` is unambiguous; nothing else is taken.
   */
  it("an UNPINNED link is left to the self-hosted door", async () => {
    refusingShell();
    const el = await openServerDoor();
    await type(el, "server-origin", "https://ohmail.example.com/pair#tok_plain");
    await type(el, "server-address", "mila@example.com");
    await submit(el);
    /* Still the self-hosted door — it may refuse the address, but it does not hand it away. */
    expect(el.textContent).toContain("Your own server");
    expect(el.textContent).not.toContain("Paste the pairing link from ohmail on that computer");
  });

  /* AND AN ORDINARY ADDRESS still reaches the self-hosted path — without this, the case above
     would pass just as well for a routing that captured everything. */
  it("an ordinary server address still goes to the self-hosted door", async () => {
    const shell = refusingShell();
    const el = await openServerDoor();
    await type(el, "server-origin", "https://ohmail.example.com");
    await type(el, "server-address", "mila@example.com");
    await submit(el);
    expect(el.textContent).toContain("Your own server");
    /* It DID try to dial — which is the self-hosted door doing its job. */
    expect(shell.calls.length, "an ordinary address was captured by the pairing route")
      .toBeGreaterThan(0);
  });
});

/**
 * ═══ THE 409 DRIVEN THROUGH THE ROUTE, NOT THE FUNCTION ════════════════════════════════════
 *
 * The unit case beside this one asserts that `pairAgainWithHost` reports a `restart_required` as a
 * refusal. That is necessary and it is not sufficient: what a person actually meets is the CARD,
 * and the defect this exists for was a correct function feeding a card that said the opposite.
 *
 * "Pairing finished — this computer is now paired with {host}" is false on this arm in both
 * halves: nothing was paired, and the pairing that IS waiting is a different one, asked for
 * earlier. So the assertion is about the sentence on screen, and it asserts the ABSENCE of the
 * success wording as well as the presence of the refusal — a card that showed both would satisfy
 * a presence-only check.
 */
describe("a redeem refused while an earlier start over is pending", () => {
  const PIN2 = "E".repeat(43);
  const LINK2 = `https://192.168.1.24:8443/pair#k1.${PIN2}.tok_pending`;

  /** A shell that proves the link, then refuses the redeem with `restart_required`. */
  function stagedShell(): { calls: string[] } {
    const calls: string[] = [];
    const encode = (status: number, body: string, statusText = "OK"): Uint8Array => {
      const meta = new TextEncoder().encode(JSON.stringify({ status, statusText, h: [] }));
      const payload = new TextEncoder().encode(body);
      const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
      new DataView(out.buffer).setUint32(0, meta.byteLength, false);
      out.set(meta, 4);
      out.set(payload, 4 + meta.byteLength);
      return out;
    };
    host.__TAURI_INTERNALS__ = {
      invoke: async (command, payload) => {
        const url = (payload as { url?: string } | undefined)?.url ?? "";
        calls.push(`${command} ${url}`.trim());
        if (command === "engine_configure") return { state: "starting", mode: "cloud" };
        if (command === "engine_status") {
          return { state: "serving", mode: "cloud", flavor: "desktop-host", mailboxId: "m1" };
        }
        if (command === "engine_request") {
          if (url === "/cloud/pair-redeem") {
            return encode(
              409,
              '{"error":{"code":"restart_required","message":"waiting to be restarted"}}',
              "Conflict",
            );
          }
          return encode(200, '{"ok":true,"base":"https://192.168.1.24:8443"}');
        }
        throw new Error(`unexpected ${command}`);
      },
    };
    return { calls };
  }

  it("shows the refusal's own sentence, and never the finished-pairing one", async () => {
    const { DoorChooser } = await import("../src/DoorChooser.js");
    stagedShell();
    mount = document.createElement("div");
    document.body.append(mount);
    root = createRoot(mount);
    await act(async () => {
      root!.render(
        h(NextIntlClientProvider, {
          locale: "en", messages: en as never, timeZone: "Europe/Zurich",
          children: h(TextProvider, {
            locale: "en", messages: en, timeZone: "Europe/Zurich",
            children: h(DoorChooser, { start: "host", onEntered: () => {} }),
          }),
        }),
      );
    });
    const el = mount;

    /* Prove the link, then press Pair — the whole route a person walks. */
    await type(el, "host-link", LINK2);
    await submit(el);
    expect(el.textContent, "the link step did not complete").toContain("Reached 192.168.1.24");
    await submit(el);

    /* THE SENTENCE THE PERSON READS. */
    expect(el.textContent).toContain("Nothing was paired.");
    expect(el.textContent).toMatch(/quit ohmail and open it again/i);
    expect(el.textContent).toMatch(/link has not been used/i);

    /* AND NOT THE SUCCESS CARD'S CLAIM — asserted as an absence, because a card showing both
       would pass a presence-only check while still telling somebody their pairing worked. */
    expect(el.textContent, "the refused pairing was reported as finished")
      .not.toMatch(/Pairing finished/i);
    expect(el.textContent).not.toMatch(/now paired with/i);

    /* AND NO START-OVER VERB. That belongs to the account-mismatch refusal, which is a different
       situation with a different cost; offering it here would invite somebody to discard mail to
       fix a restart. */
    expect(
      [...el.querySelectorAll("button")].map((b) => b.textContent ?? ""),
      "the start-over verb was offered for a refusal that only needs a restart",
    ).not.toContain("Start over");
  });
});
