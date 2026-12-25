/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FileTile } from "../../src/mail/Reading/FileTile.js";

afterEach(cleanup);

describe("FileTile size as description", () => {
  it("a labelled tile carries its printed size as the accessible description, each tile its own", () => {
    render(
      <>
        <FileTile kind="TXT" name="notes.txt" size="3 KB" main={{ label: "Preview notes.txt" }} />
        <FileTile kind="TXT" name="list.txt" size="8 KB" main={{ label: "Preview list.txt" }} />
        <FileTile kind="TXT" name="plain.txt" main={{ label: "Preview plain.txt" }} />
      </>,
    );

    const notes = screen.getByRole("button", { name: "Preview notes.txt", description: "3 KB" });
    const list = screen.getByRole("button", { name: "Preview list.txt", description: "8 KB" });

    const notesDescribedBy = notes.getAttribute("aria-describedby");
    const listDescribedBy = list.getAttribute("aria-describedby");
    expect(notesDescribedBy).toBeTruthy();
    expect(notesDescribedBy).not.toBe(listDescribedBy);
    expect(document.getElementById(notesDescribedBy ?? "missing")?.textContent).toBe("3 KB");
    expect(document.getElementById(listDescribedBy ?? "missing")?.textContent).toBe("8 KB");

    const plain = screen.getByRole("button", { name: "Preview plain.txt" });
    expect(plain.getAttribute("aria-describedby")).toBeNull();
  });
});
