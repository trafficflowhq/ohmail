/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FileNotArrived } from "../../src/mail/Reading/FileNotArrived.js";

afterEach(cleanup);

const FADED = { kind: "PDF", state: "failed", line: "Offline" } as const;

describe("a failed tile says which file a second try fetches", () => {
  it("each Try again button points, by description, at its own file name", () => {
    render(
      <>
        <FileNotArrived {...FADED} name="a.pdf" way={{ label: "Try again" }} />
        <FileNotArrived {...FADED} name="b.pdf" way={{ label: "Try again" }} />
      </>,
    );
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    expect(buttons).toHaveLength(2);
    const names = buttons.map((button) => {
      const id = button.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      return document.getElementById(id as string)?.textContent;
    });
    expect(names).toEqual(["a.pdf", "b.pdf"]);
  });

  it("with a full name the button keeps it as its own name and carries no description", () => {
    render(<FileNotArrived {...FADED} name="a.pdf" way={{ label: "Save", full: "Save a.pdf" }} />);
    const button = screen.getByRole("button", { name: "Save a.pdf" });
    expect(button.getAttribute("aria-describedby")).toBeNull();
  });
});
