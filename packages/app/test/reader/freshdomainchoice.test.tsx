/** @vitest-environment jsdom */
/**
 * The question about other senders' rules: a second-radio choice belongs to the rules it was made for. Where the
 * rules change under the dialog, keep comes back; where they read the same, the choice stays.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import type { ContactQuestion } from "@ohmail/app-logic/press";
import en from "../../messages/screener.en.json" with { type: "json" };
import { TextProvider } from "../../src/text/index.js";
import { OthersQuestion } from "../../src/reader/contact/OthersQuestion.js";

const stamp = "2026-01-01T00:00:00.000Z";

/** The rule fixture from the domain-rank test: one enabled sender rule of its own at the domain. */
const senderRule = (match: string): RuleEntity => ({
  id: "own-rule",
  kind: "sender",
  match,
  destination: "INBOX",
  priority: 0,
  provenance: "manual",
  enabled: true,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: stamp,
  updatedAt: stamp,
});

const questionFor = (match: string): ContactQuestion => ({
  rules: [senderRule(match)],
  senders: 1,
  moves: { keep: 1, remove: 2 },
});

function tree(question: ContactQuestion, onAnswer: (answer: "keep" | "remove") => void) {
  return (
    <TextProvider locale="en" messages={en} timeZone="UTC">
      <OthersQuestion
        question={question}
        place="News"
        address="owner@example.test"
        onAnswer={onAnswer}
        onClose={vi.fn()}
      />
    </TextProvider>
  );
}

const keepRadio = () => screen.getByRole("radio", { name: /^Keep their own rules/ });
const secondRadio = () => screen.getByRole("radio", { name: /Everyone at @example\.test → News/ });
const goButton = () => screen.getByRole("button", { name: "File to News" });

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

it("a choice made for one sender's rule comes back to keep when another sender's rule takes its place", () => {
  const onAnswer = vi.fn();
  const view = render(tree(questionFor("a@example.test"), onAnswer));
  fireEvent.click(secondRadio());
  expect(keepRadio()).toHaveProperty("ariaChecked", "false");
  view.rerender(tree(questionFor("b@example.test"), onAnswer));
  expect(keepRadio()).toHaveProperty("ariaChecked", "true");
  fireEvent.click(goButton());
  expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual(["keep"]);
});

it("an unchanged rule keeps the second choice checked and reported", () => {
  const onAnswer = vi.fn();
  const view = render(tree(questionFor("a@example.test"), onAnswer));
  fireEvent.click(secondRadio());
  view.rerender(tree(questionFor("a@example.test"), onAnswer));
  expect(keepRadio()).toHaveProperty("ariaChecked", "false");
  expect(secondRadio()).toHaveProperty("ariaChecked", "true");
  fireEvent.click(goButton());
  expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual(["remove"]);
});
