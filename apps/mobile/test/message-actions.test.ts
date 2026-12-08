/**
 * THE MESSAGE SCREEN'S VERBS, ON A REAL WIRE — every new action in `src/state/live.ts`
 * (mirrored from the webapp's `AppShell.onMessageAction` arms) driven through the same
 * `bootEngine` composition the app runs, against the loopback mail server.
 *
 * What bites, per verb:
 *  · reply / reply all / forward ride `mail_send` — TWO requests (`POST /drafts`, then
 *    `POST /drafts/:id/send`), the envelope derived exactly as the webapp derives it: a plain
 *    reply leaves it to `Engine.enrich` (to = the sender, `Re:` subject, the parent's
 *    mailbox), reply-all carries `replyAllRecipients`' own envelope, a forward carries
 *    `forwardOf`, `Fwd:` and only the recipients the user typed — and REFUSES a `no_forward`
 *    parent before anything reaches the wire;
 *  · the three horizons are TOGGLES — the verb that filed a message takes it out again;
 *  · Resurface's chooser writes the chosen instant; Now writes the `resurfaced` state, not a
 *    date; Done on a scheduled message clears the booking AND files it read;
 *  · Move and the deliberate read switch are the same one-mutation verbs every list uses;
 *  · tag toggle / tag-or-create hit `POST /messages/:id/tags` with the delta, never a labels
 *    array;
 *  · Screening runs the webapp's rule ladder: a standing same-kind rule is RETARGETED (never
 *    duplicated), no standing rule means ONE `rule_create` with `applyRetro`, and a sender
 *    still waiting at the gate is decided with `screener_decide` (the server promotes the
 *    rule; no second row is written);
 *  · a server refusal ROLLS BACK and answers `false` with the failure sentence — measured
 *    with an armed 422, not a stubbed adapter.
 */
import type { EngineMessage } from "@ohmail/wire";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sayArg } from "../src/refusal";
import { FOLDER_OF_VIEW } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { Copy } from "../src/copy";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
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


/** One test-world per case: server, allow-rule for the standing sender, one message. */

const wire = (fake: ReturnType<typeof mailServer>, method: string, path: string) =>
  fake.seen.filter((r) => r.method === method && r.url === path);

/**
 * THE ROW THE SCREEN PRESSES ON, built the way the app builds it — `liveMessage` over the
 * PROJECTION, so `presentedFolder` is the sender's routing and `folder` is where the mail is
 * filed. The move panel and `move()` are driven through this and never through a hand-made
 * object: the whole defect was the two places being one value, and a fixture that supplies them
 * separately could not see it.
 */

/** Poll a condition to settledness — for the deliberately-unawaited dispatches. */
async function settle(cond: () => boolean, ms = 1000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
}








/**
 * ── 0.19: THE PAST-MAIL ANSWER TRAVELS FROM THE PHONE TOO ────────────────────────────────
 *
 * The phone sent a hard `applyRetro: true` with nothing on screen saying so, on every path: a
 * promise the person could neither read nor decline. The sheet now carries the switch, and these
 * assert what reaches the WIRE for each answer — including the two paths that had no way to say
 * it at all, the retarget and the rule that already points at the destination.
 */
describe("applying the rule to past mail, from the phone", () => {





  /**
   * THE SWITCH IS ON THE SHEET AND WIRED TO THE DISPATCH. There is no React Native renderer in
   * this workspace (`send-later-not-on-this-phone.test.ts` records it), so what a mount would have
   * added — is the control actually wired — is read off the file. Needles are CODE, never comment
   * prose: the switch's role and checked state, and the argument reaching `screenSender`.
   */

  it("the sheet's caption follows the answer, and never claims mail simply moves", () => {
    // The old single sentence promised "what is already here moves", which the pass does not do —
    // it re-evaluates and skips anything the person already acted on.
    expect(Copy.screeningNoteRetro("@x.test")).toContain("applies the rule to the rest of the mail it has already filed");
    expect(Copy.screeningNoteRetro("@x.test")).toContain("left alone");
    expect(Copy.screeningNote("@x.test")).toContain("The rest of their mail here stays where it is");
    // The press files the letter pressed on now, on either answer, and the caption says so first.
    for (const s of [Copy.screeningNote("@x.test"), Copy.screeningNoteRetro("@x.test")]) expect(s).toMatch(/^This message moves there now\./);
    for (const s of [Copy.screeningNote("@x.test"), Copy.screeningNoteRetro("@x.test")]) {
      expect(s, "no sentence may promise that the backlog simply moves").not.toContain("is already here moves");
    }
    expect(Copy.screeningRetroToggle).toBeTruthy();
  });
});

