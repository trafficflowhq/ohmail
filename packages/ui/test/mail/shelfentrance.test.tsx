/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FolderFold, FolderShelf } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
});

function Harness({ canFind }: { canFind: boolean }) {
  const [open, setOpen] = useState(false);
  const name = open ? "Show fewer folders" : "Show all folders";
  return (
    <>
      <FolderShelf
        label="Folders"
        expanded
        folders={open ? [] : [{ id: "shelf-work", name: "Work" }]}
        all={{ name, label: name, expanded: open, onToggle: () => setOpen(!open) }}
      >
        {open ? (
          <FolderFold
            label="All folders"
            find={canFind ? { label: "Find folder", value: "" } : undefined}
            groups={[
              {
                folders: [
                  { id: "work", name: "Work" },
                  { id: "travel", name: "Travel" },
                ],
              },
            ]}
          />
        ) : null}
      </FolderShelf>
      <button type="button">Settings</button>
    </>
  );
}

describe("opening every folder by keyboard", () => {
  it("walks the reader on to the find line", () => {
    const view = render(<Harness canFind />);
    const toggle = view.getByRole("button", { name: "Show all folders" });
    toggle.focus();
    fireEvent.click(toggle, { detail: 0 });
    expect(document.activeElement).toBe(view.getByRole("textbox", { name: "Find folder" }));
  });

  it("lands on the first folder when there is no find line", () => {
    const view = render(<Harness canFind={false} />);
    const toggle = view.getByRole("button", { name: "Show all folders" });
    toggle.focus();
    fireEvent.click(toggle, { detail: 0 });
    expect(document.activeElement).toBe(view.getByRole("button", { name: "Work" }));
  });

  it("leaves a pointer click where it was", () => {
    const view = render(<Harness canFind />);
    const toggle = view.getByRole("button", { name: "Show all folders" });
    toggle.focus();
    fireEvent.click(toggle, { detail: 1 });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });
});
