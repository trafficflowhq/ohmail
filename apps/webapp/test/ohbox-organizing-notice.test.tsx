/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import { organizingNoticeOf } from "../../../packages/app-logic/src/ohbox/organizing-notice.js";
import { mountStage, stageRow } from "./_first-run-stage.js";

beforeEach(resetDecisionAskedForTests);
afterEach(cleanup);

it("follows an agreement from the stale roster through first attach and a later stop", async () => {
  const fresh = { ...stageRow(), status: "connected" };
  const stage = await mountStage({ rows: [fresh], service: "managed", at: "#/first-run?mailbox=mb-1" });
  expect(organizingNoticeOf([fresh])?.mailboxes[0]?.why).toBe("never_agreed");
  await stage.press("Agree and start organizing");
  const stamp = "2026-12-04T10:00:00.000Z";
  const pending = { ...fresh, organizeConsentedAt: stamp, takeoverAuthorizedAt: stamp };
  const attached = { ...pending, organizerRole: "organizer" as const, takeoverAuthorizedAt: null };
  const stopped = { ...attached, organizerRole: "reader" as const, organizerState: "stopped" as const };
  expect([
    organizingNoticeOf([fresh]),
    organizingNoticeOf([pending]),
    organizingNoticeOf([attached]),
    organizingNoticeOf([stopped])?.mailboxes[0]?.why,
  ]).toEqual([null, null, null, "stopped"]);
  stage.unmount();
});

it("reports only the idle mailbox when another is waiting for its first attach", () => {
  const idle = { ...stageRow(), status: "connected" };
  const stamp = "2026-12-04T10:00:00.000Z";
  const pending = { ...idle, id: "pending", organizeConsentedAt: stamp, takeoverAuthorizedAt: stamp };
  expect(organizingNoticeOf([pending, idle])).toEqual({
    every: false,
    mailboxes: [{ id: idle.id, address: idle.address, why: "never_agreed" }],
  });
});
