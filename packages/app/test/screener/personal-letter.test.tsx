/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { toSuggestion } from "@ohmail/app-logic/screener/screener-suggest";
import { modelOf, mountPlace, sender } from "./screener-world.js";

afterEach(cleanup);

it.each([
  ["en", "The Screener suggests the Ohbox because this looks like a personal letter."],
  ["de", "Der Screener schlägt die Ohbox vor, weil das wie eine persönliche Nachricht wirkt."],
] as const)("explains personal advice once in %s", (lang, sentence) => {
  const row = sender("letter", "Robin Fern", {
    from: { name: "Robin Fern", address: ["robin.fern", "orchard.example"].join("@") },
    ai: toSuggestion({
      decision: "yes",
      destination: "INBOX",
      confidence: 0.6,
      rationale: "",
      reasonCode: "personal_letter",
    }),
  });
  mountPlace(modelOf({ flushes: 0 }, { waiting: [row], waitingCount: 1 }), { lang });
  const reading = within(screen.getByRole("region", { name: /^(Reading|Lesen)$/ }));
  expect(reading.getByText(sentence, { exact: true })).toBeTruthy();
  expect(
    reading.queryByText(
      /^(?:This looks like a personal letter|Das sieht nach einer persönlichen Nachricht aus)\.$/u,
    ),
  ).toBeNull();
});
