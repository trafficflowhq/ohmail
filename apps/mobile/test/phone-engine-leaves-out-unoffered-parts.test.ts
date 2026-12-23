/**
 * What a phone never offers stays out of its engine, and a twin under `apps/sidecar/src/phone/` stands in for each part.
 * This file reads the parts out of the artifact's graph. Why nothing on a phone reaches a twin, and what each answers,
 * is in `apps/sidecar/test/phone-engine-substitutes.test.ts`.
 */
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";

import { buildPhoneEngine, REPO } from "../scripts/bundle-engine.mjs";

let outputs: Array<{ inputs: Record<string, { bytesInOutput: number }> }> = [];
let applied: Array<[string, string]> = [];
beforeAll(async () => {
  const built = await buildPhoneEngine({ write: false }) as unknown as {
    metafile: { outputs: Record<string, (typeof outputs)[number]> }; applied: typeof applied;
  };
  outputs = Object.values(built.metafile.outputs);
  applied = built.applied;
}, 120_000);

/** What one source file weighs in the artifact; a file that is absent, or only read, weighs nothing. */
const bytes = (file: string): number => Math.max(0, ...outputs.map((o) => o.inputs[file]?.bytesInOutput ?? 0));
const carriesTwin = (twin: string): void => {
  expect(bytes(`apps/sidecar/src/phone/${twin}.ts`), twin).toBeGreaterThan(0);
  expect(applied.filter(([, to]) => to === join(REPO, "apps/sidecar/src/phone", `${twin}.ts`)).length, twin).toBeGreaterThan(0);
};

it("the sessions of devices paired with a host, but for the credential check the mailbox service makes", () => {
  carriesTwin("session-lifecycle");
  expect(bytes("packages/services/src/auth/session-lifecycle.ts")).toBeLessThan(4_000);
});

it("the two passes that ask a model", () => {
  carriesTwin("model-passes");
  expect(bytes("packages/organizer/src/screener-auto-suggest.ts")).toBe(0);
  expect(bytes("packages/organizer/src/needs-action-pass.ts")).toBe(0);
});

it("drafts a model writes and the pass that sends at an appointment, but for the two numbers it shares", () => {
  carriesTwin("drafts-and-appointments");
  expect(bytes("packages/services/src/drafting-service.ts")).toBe(0);
  expect(bytes("packages/services/src/schedule-send-pass.ts")).toBeLessThan(1_000);
});

it("the desktop window's outbox file", () => {
  carriesTwin("window-outbox");
  expect(bytes("apps/sidecar/src/window-outbox.ts")).toBe(0);
});
