import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_DRAFT_THREAD_MESSAGES } from "@trafficflow/core/mail";

import en from "../../../packages/app/messages/mailboxes.en.json";
import de from "../../../packages/app/messages/mailboxes.de.json";
import desktopEn from "../../../packages/app/messages/desktop.en.json";
import desktopDe from "../../../packages/app/messages/desktop.de.json";
import enSite from "../../../packages/app/messages/site.en.json";
import deSite from "../../../packages/app/messages/site.de.json";

/** The consent names the context sent for drafts. The drafting service supplies both limits. */
/* @reads: packages/services/src/drafting-service.ts packages/app/src/mailboxes/first-run/Ai.tsx */
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const SERVICE = read("../../../packages/services/src/drafting-service.ts");

function constant(name: string): number {
  const found = new RegExp(`const ${name} = (\\d+);`).exec(SERVICE)?.[1];
  expect(found, `${name} is no longer a literal in drafting-service.ts`).toBeDefined();
  return Number(found);
}

describe("the Cloud consent step says what a draft sends", () => {
  const THREAD = MAX_DRAFT_THREAD_MESSAGES;
  const NOTES = constant("DEFAULT_KB_K");

  it("the service still grounds a draft in the thread and the knowledge base", () => {
    expect(SERVICE).toContain("const threadMessages = await this.retrieveThreadContext(ctx, target, fullConversation)");
    expect(SERVICE).toContain("const kbHits = await this.kb.retrieve(ctx, query, deps.k ?? DEFAULT_KB_K, { manualOnly: true })");
    expect(SERVICE).toMatch(/context: \{\s+kbEntries: kbHits\.map\(\(e\) => \(\{ title: e\.title, content: e\.content \}\)\),\s+threadMessages,\s+\}/);
  });

  it("the first-run step shows this sentence", () => {
    const ai = read("../../../packages/app/src/mailboxes/first-run/Ai.tsx");
    expect(ai).toContain('say("onboarding.aiSends")');
    expect(ai).toContain('door === "cloud" ? [{ note: say("onboarding.aiDraftSends") }]');
    expect(ai).not.toContain("providerCloudBody");
  });

  it("names both counts, in English and German, and no longer says only", () => {
    expect(en.onboarding.aiSends).toMatch(/sender.*subject.*extract/);
    expect(de.onboarding.aiSends).toMatch(/Absender.*Betreff.*Auszug/);
    expect(en.onboarding.aiDraftSends).toBe("A draft sends a short extract from the message and its conversation.");
    expect(de.onboarding.aiDraftSends).toContain("kurzen Auszug");
    expect(desktopEn.aiProvider.note).toContain(`up to ${THREAD} other messages in its thread`);
    expect(desktopEn.aiProvider.note).toContain(`up to ${NOTES} matching knowledge-base notes`);
    expect(desktopDe.aiProvider.note).toContain(`bis zu ${THREAD} weiteren Nachrichten im Thread`);
    expect(desktopDe.aiProvider.note).toContain(`bis zu ${NOTES} passende Notizen aus der Wissensdatenbank`);
  });
});
