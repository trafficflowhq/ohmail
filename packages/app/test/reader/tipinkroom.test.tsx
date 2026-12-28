/** @vitest-environment jsdom */
/**
 * A snippet padded with tokens that draw nothing keeps its first useful words in the tip: whole filler
 * tokens fall away, joiners inside words and punctuation stay.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Squares } from "../../src/reader/Squares.js";
import { letter } from "./support/fake-mail.js";

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/ui/mail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/mail")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    ReadSquares: (props: { tips: readonly ReactNode[] }) =>
      createElement("div", { "data-testid": "square-tip" }, props.tips[0]),
  };
});

/** The preview line of the first message's tip, as the squares hand it over. */
function previewLine(snippet: string): string {
  cleanup();
  render(
    <Squares
      messages={[letter("first", { snippet }), letter("second", { snippet: "plain" })]}
      walk={{ here: 0, jump: vi.fn(() => true), latestFar: false, refreshLayout: () => undefined }}
      place="top"
      column={null}
      waitForFit={false}
    />,
  );
  const head = screen.getByTestId("square-tip").querySelector(".oh-square-tip-head");
  return head?.nextElementSibling?.textContent ?? "";
}

afterEach(cleanup);

describe("the padded conversation preview", () => {
  it("drops a run of combining fillers between words", () => {
    expect(previewLine(`Update ${"͏ ".repeat(36)}Gate 7`)).toBe("Update Gate 7");
  });

  it("drops leading joiners and keeps the word behind them", () => {
    expect(previewLine(`${"‌ ".repeat(36)}Gate 7`)).toBe("Gate 7");
  });

  it("keeps the joiner inside a word", () => {
    expect(previewLine("Meet 👩‍🔧 at 9")).toBe("Meet 👩‍🔧 at 9");
  });
});
