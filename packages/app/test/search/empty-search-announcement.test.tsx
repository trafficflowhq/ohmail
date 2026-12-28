/**
 * A settled search with no match says so to a reader: the empty answer stands as a status region and speaks
 * its words once the place has settled, whether the walk ended empty or the store confirmed zero.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchEmpty } from "../../src/search/SearchEmpty.js";
import { NONE } from "../../src/host/index.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

type Props = Parameters<typeof SearchEmpty>[0];

function props(over: Partial<Props["model"]>): Props {
  return {
    model: {
      indexing: false,
      settledEmpty: false,
      nothingMatched: false,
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
    lines: [],
  };
}

describe("a settled search without a match", () => {
  it("says nothing matched once the search settles, by walk or by the store", () => {
    const { rerender } = render(<SearchEmpty {...props({})} />);
    expect(screen.queryByRole("status")).toBeNull();

    rerender(<SearchEmpty {...props({ settledEmpty: true })} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("nothingMatched");

    rerender(<SearchEmpty {...props({ nothingMatched: true })} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("nothingMatched");
  });

  it("stays silent while the store is still indexing", () => {
    render(<SearchEmpty {...props({ indexing: true, nothingMatched: true })} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("nothingMatched")).toBeNull();
  });
});
