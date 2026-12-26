/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { toSuggestion } from "@ohmail/app-logic/screener/screener-suggest";
import {
  capSuggestion,
  classifierHeaderFacts,
  coerceScreeningResult,
  screenerAdviceSnapshot,
  senderCheck,
} from "@trafficflow/core/mail";
import { modelOf, mountPlace, sender } from "../packages/app/test/screener/screener-world.js";

afterEach(cleanup);

it.each(["Re: Joris?", "Winter sale"])("shows the Spam chip for %s", (subject) => {
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  const signals = senderCheck({
    fromAddress: "post@lanternshop.example",
    subject,
    snippet: "Our latest collection.",
    screening: {
      mailboxAddress: "reader@harbour.example",
      writtenToDomain: false,
      providerSpam: false,
      headers: classifierHeaderFacts({}, false),
    },
  });
  const verdict = capSuggestion(
    coerceScreeningResult({ destination: "ohmail/Quarantine", confidence: 0.98 }),
    signals,
  );
  const ai = toSuggestion({
    ...screenerAdviceSnapshot(verdict, signals, "people_and_replied"),
    rationale: verdict.rationale,
  });
  const queued = sender("mira", "Mira", { ai });
  mountPlace(modelOf({ flushes: 0 }, { waiting: [queued], waitingCount: 1 }));
  const row = within(screen.getByRole("list", { name: "Screener" }));
  expect(row.queryAllByText("Review AI result")).toHaveLength(0);
  expect(row.getByRole("button", { name: "Spam" })).toBeTruthy();
});

it("names the Spam answer even when the sender needs confirmation", () => {
  const ai = toSuggestion({
    decision: "hold",
    destination: "ohmail/Screener",
    confidence: 0,
    rationale: "",
    modelSpam: true,
  });
  const queued = sender("mira", "Mira", { ai });
  mountPlace(modelOf({ flushes: 0 }, { waiting: [queued], waitingCount: 1 }));
  const row = within(screen.getByRole("list", { name: "Screener" }));
  expect(row.getAllByRole("button", { name: /Spam/ }).length).toBeGreaterThan(0);
  expect(row.queryAllByText("Review AI result")).toHaveLength(0);
});
