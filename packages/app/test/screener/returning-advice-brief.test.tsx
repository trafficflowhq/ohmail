/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ScreenerSenderDTO } from "@ohmail/wire";

vi.mock("../../src/screener/contract.js", () => ({ useNoAdvice: () => null }));
vi.mock("../../src/screener/sender/Share.js", () => ({
  ShareNotice: () => null,
  waitingShare: () => false,
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, values?: { why?: string }) => values?.why ?? key,
}));
vi.mock("@ohmail/app-logic/screener", () => ({
  PILE_KEY: { ohbox: "ohboxPile" },
  PILE_VERB_KEY: {},
  suggestionWords: () => ({
    dest: "ohbox",
    sure: null,
    lines: [],
    reason: { key: "aiWhy", values: { why: "Lumi ".repeat(24) } },
  }),
}));
import { DecisionLines } from "../../src/screener/sender/Sentence.js";

const why = "Lumi ".repeat(24);
const senderA = { id: "a", ai: null } as unknown as ScreenerSenderDTO;
const senderB = { id: "b", ai: null } as unknown as ScreenerSenderDTO;

afterEach(cleanup);

it("brings the short explanation back when the sender is opened again", () => {
  const { container, rerender } = render(<DecisionLines sender={senderA} />);
  expect(container.querySelector(".sc-brief")).toBeTruthy();
  const details = container.querySelector("details.sc-suggestion");
  expect(details).toBeInstanceOf(HTMLDetailsElement);
  details!.open = true;
  fireEvent(details!, new Event("toggle"));
  rerender(<DecisionLines sender={senderB} />);
  rerender(<DecisionLines sender={senderA} />);
  const back = container.querySelector("details.sc-suggestion");
  expect(back).toBeInstanceOf(HTMLDetailsElement);
  expect(back!.open).toBe(false);
  const brief = back!.querySelector(".sc-brief")!.textContent;
  expect(brief).toContain("Lumi");
  expect(brief).toMatch(/…$/);
});

it("keeps the sender the reader left open", () => {
  const { container, rerender } = render(<DecisionLines sender={senderA} />);
  const details = container.querySelector("details.sc-suggestion");
  details!.open = true;
  fireEvent(details!, new Event("toggle"));
  rerender(<DecisionLines sender={senderA} />);
  expect(container.querySelector("details.sc-suggestion")!.open).toBe(true);
  expect(container.querySelector(".sc-explanation")!.textContent).toBe(why);
  expect(container.querySelector(".sc-brief")).toBeNull();
});
