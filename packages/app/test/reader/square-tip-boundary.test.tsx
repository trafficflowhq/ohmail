/** @vitest-environment jsdom */
/**
 * The tip's preview cut keeps the last whole word the cut allows: a word ending at the cut stays, and an
 * accented letter the cut would split falls away whole. The squares component is replaced by one that shows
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

describe("the boundary of the conversation preview", () => {
  it("keeps the whole word that ends at the cut", () => {
    expect(previewLine(`${"a".repeat(59)} Paid today`)).toBe(`${"a".repeat(59)} Paid…`);
  });

  it("drops the whole accented letter the cut would split", () => {
    expect(previewLine(`${"a".repeat(63)}e\u0301mail`)).toBe(`${"a".repeat(63)}…`);
  });

  it("still ends a lone word past the cut with the ellipsis", () => {
    expect(previewLine(`${"a".repeat(60)} hello`)).toBe(`${"a".repeat(60)}…`);
  });

  it("leaves a snippet at the ceiling whole and unmarked", () => {
    expect(previewLine("a".repeat(64))).toBe("a".repeat(64));
  });
});
