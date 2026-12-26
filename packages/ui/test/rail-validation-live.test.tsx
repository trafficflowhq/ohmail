/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RailField } from "../src/mail/Shell/RailField.js";

afterEach(cleanup);

const problem = (name: string) => (name === "Work" ? "Already exists" : undefined);

/** Renders the rail's folder line and hands back the status region that must be there before any typing. */
const openField = () => {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const { container } = render(
    <RailField label="Folder" icon="folder" problem={problem} onCommit={onCommit} onCancel={onCancel} />,
  );
  const box = screen.getByRole("textbox", { name: "Folder" });
  const status = container.querySelector("[role=status]");
  expect(status).not.toBeNull();
  return { box, status: status!, onCommit, onCancel };
};

describe("a folder name's trouble is spoken in the one status region that was there before typing", () => {
  it("announces a refusal in place, keeping focus and its reference in the textbox", () => {
    const { box, status } = openField();
    expect(status.textContent).toBe("");
    expect(box.hasAttribute("aria-invalid")).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    fireEvent.change(box, { target: { value: "Work" } });
    expect(containerHas(status)).toBe(true);
    expect(status.textContent).toBe("Already exists");
    expect(box.getAttribute("aria-describedby")).toBe(status.id);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(box);
  });

  it("empties the same region again for a name without trouble", () => {
    const { box, status, onCommit, onCancel } = openField();
    fireEvent.change(box, { target: { value: "Work" } });
    expect(status.textContent).toBe("Already exists");
    fireEvent.change(box, { target: { value: "Books" } });
    expect(containerHas(status)).toBe(true);
    expect(status.textContent).toBe("");
    expect(box.hasAttribute("aria-invalid")).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

const containerHas = (node: Element) => node.isConnected;
