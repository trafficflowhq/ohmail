/** @vitest-environment jsdom */
/**
 * The conversation preview a square's tip carries: the ceiling of 64 UTF-16 units must never leave half of a
 * two-unit symbol behind. The text hooks echo their key and the squares component is replaced by one that shows
 * only the first tip, so the preview's exact characters are all there is to read.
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

describe("the preview at the end of a conversation", () => {
  it("keeps the cut whole when the ceiling would split a two-unit symbol", () => {
    expect(previewLine(`${"a".repeat(63)}📷b`)).toBe(`${"a".repeat(63)}…`);
    expect(previewLine(`${"a".repeat(62)}📷b`)).toBe(`${"a".repeat(62)}📷…`);
  });

  it("leaves a preview at the ceiling unmarked and folds a word the cut split", () => {
    expect(previewLine(`${"a".repeat(62)}📷`)).toBe(`${"a".repeat(62)}📷`);
    expect(previewLine(`${"a".repeat(60)} hello`)).toBe(`${"a".repeat(60)}…`);
  });
});
