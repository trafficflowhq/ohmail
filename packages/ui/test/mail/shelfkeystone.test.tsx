/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FolderShelf } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
});

describe("the keyboard when Show fewer goes away", () => {
  const team = () => <button type="button">Team</button>;
  const shown = { name: "Show fewer", label: "Show fewer", expanded: true };

  it("brings the keyboard back to the Folders line when the row of all folders is taken away", () => {
    const view = render(
      <FolderShelf label="Folders" expanded folders={[]} all={shown}>
        {team()}
      </FolderShelf>,
    );
    const fewer = view.getByRole("button", { name: "Show fewer" });
    fewer.focus();
    expect(document.activeElement).toBe(fewer);
    view.rerender(
      <FolderShelf label="Folders" expanded folders={[]} all={undefined}>
        {team()}
      </FolderShelf>,
    );
    const folders = view.getByRole("button", { name: "Folders" });
    expect(document.activeElement).toBe(folders);
    expect(folders.getAttribute("aria-expanded")).toBe("true");
  });

  it("leaves the keyboard where the reader moved it when the row goes away", () => {
    const view = render(
      <FolderShelf label="Folders" expanded folders={[]} all={shown}>
        {team()}
      </FolderShelf>,
    );
    const fewer = view.getByRole("button", { name: "Show fewer" });
    fewer.focus();
    view.getByRole("button", { name: "Team" }).focus();
    view.rerender(
      <FolderShelf label="Folders" expanded folders={[]} all={undefined}>
        {team()}
      </FolderShelf>,
    );
    expect(document.activeElement?.textContent).toBe("Team");
  });
});
