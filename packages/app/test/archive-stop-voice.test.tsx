/**
 * The line under a bounded search: a line that offers to search older mail is a settled verdict, so it is said
 * as a status, and its press searches on.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchVerdictLine } from "../src/search/SearchVerdictLine.js";
import type { SaidLine } from "../src/search/verdict-words.js";

vi.mock("../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

const model = { nearEnd: vi.fn() } as unknown as SearchListModel;

describe("a line that offers older mail is heard as a settled verdict", () => {
  it("says the stopped search as a status and its press searches on", () => {
    render(<SearchVerdictLine model={model} lines={[{ say: "Stopped", further: true } as SaidLine]} />);
    expect(screen.getByRole("status").textContent).toContain("Stopped");
    screen.getByRole("button", { name: "saidBoundedFurther" }).click();
    expect(model.nearEnd).toHaveBeenCalledTimes(1);
  });

  it("keeps the status once the walk answered whole, and says nothing when there is no offer", () => {
    const { rerender } = render(
      <SearchVerdictLine model={model} lines={[{ say: "No recent matches", further: true } as SaidLine]} />,
    );
    expect(screen.getByRole("status").textContent).toContain("No recent matches");
    rerender(<SearchVerdictLine model={model} lines={[{ say: "Estimate" } as SaidLine]} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
