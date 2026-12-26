/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FigureTable } from "../../src/mail/index.js";

afterEach(cleanup);

describe("FigureTable, knowing which mailbox a figure belongs to", () => {
  it("describes every numeric cell by the name of its row, so equal figures are told apart", () => {
    render(
      <FigureTable
        columns={["Mailbox", "Size"]}
        rows={[
          { id: "a", name: "Home", figures: ["2 MB"] },
          { id: "b", name: "Work", figures: ["2 MB"] },
        ]}
        sum={{ name: "Total", figures: ["4 MB"] }}
      />,
    );
    const homes = screen.getAllByRole("cell", { name: "2 MB" });
    expect(homes).toHaveLength(2);
    const work = screen.getByRole("cell", { name: "2 MB", description: "Work" });
    expect(homes).toContain(work);
    expect(screen.getByRole("cell", { name: "2 MB", description: "Home" })).not.toBe(work);
    expect(screen.getByRole("cell", { name: "4 MB", description: "Total" })).toBeTruthy();
  });

  it("keeps the column header and the name cell of a row without a description", () => {
    render(
      <FigureTable
        columns={["Mailbox", "Size"]}
        rows={[{ id: "a", name: "Home", figures: ["2 MB"] }]}
        sum={{ name: "Total", figures: ["2 MB"] }}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Size" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Home" }).getAttribute("aria-describedby")).toBe(null);
  });
});
