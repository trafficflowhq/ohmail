/**
 * The empty answer's title waits for BOTH indexes: while the store still reads older mail, only partial coverage
 * is known, so the progress line stands and the settled title holds back until the store's index finishes.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchEmpty } from "../../src/search/SearchEmpty.js";
import { NONE } from "../../src/host/index.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

type Props = Parameters<typeof SearchEmpty>[0];

function props(over: Partial<Props["model"]>, lines: Props["lines"]): Props {
  return {
    model: {
      indexing: false,
      settledEmpty: false,
      nothingMatched: true,
      text: "fern",
      addressOnly: false,
      partsSaid: false,
      ...over,
    } as unknown as Props["model"],
    beside: {
      junk: NONE,
      events: NONE,
      go: { address: () => {} },
    } as unknown as Props["beside"],
    lines,
  };
}

describe("the empty title waits for the store's index", () => {
  it("holds the title back while the store indexes at zero and at forty percent", () => {
    const progress = [{ say: "saidIndexing", busy: true }];
    const { rerender } = render(<SearchEmpty {...props({ storeIndexing: 0 }, progress)} />);
    expect(screen.getByText("saidIndexing")).toBeTruthy();
    expect(screen.queryByText("nothingMatched")).toBeNull();

    rerender(<SearchEmpty {...props({ storeIndexing: 40 }, progress)} />);
    expect(screen.getByText("saidIndexing")).toBeTruthy();
    expect(screen.queryByText("nothingMatched")).toBeNull();
  });

  it("says nothing matched once the store's index has finished", () => {
    const { rerender } = render(
      <SearchEmpty {...props({ storeIndexing: 0 }, [{ say: "saidIndexing", busy: true }])} />,
    );
    rerender(<SearchEmpty {...props({ storeIndexing: null }, [])} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("nothingMatched");
  });
});
