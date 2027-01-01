/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTile } from "../../src/mail/Reading/FileTile.js";

afterEach(cleanup);

describe("FileTile keeps one Tab stop when the tile and the save press are one", () => {
  it("a tile without a preview, saved by the same handler, holds one Tab stop: the tile stays, the arrow leaves", () => {
    const press = vi.fn();
    const action = { label: "Download x.zip", onPress: press };
    render(<FileTile kind="ZIP" name="x.zip" main={action} save={{ label: action.label, onPress: press }} />);

    const buttons = screen.getAllByRole("button", { name: "Download x.zip" });
    expect(buttons).toHaveLength(2);
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1]);

    buttons.forEach((b) => b.click());
    expect(press).toHaveBeenCalledTimes(2);
  });

  it("a tile with its own preview and its own save keeps both Tab stops and each press", () => {
    const preview = vi.fn();
    const download = vi.fn();
    render(
      <FileTile
        kind="PDF"
        name="x.pdf"
        main={{ label: "Preview x.pdf", onPress: preview }}
        save={{ label: "Download x.pdf", onPress: download }}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, 0]);

    const previewButton = screen.getByRole("button", { name: "Preview x.pdf" });
    const downloadButton = screen.getByRole("button", { name: "Download x.pdf" });
    previewButton.click();
    downloadButton.click();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
  });
});

it("the way off a letter takes the caret from no line: the mouse press is its own alone", () => {
  const off = vi.fn();
  render(<FileTile kind="PDF" name="x.pdf" off={{ label: "Remove x.pdf", onPress: off }} />);
  const cross = screen.getByRole("button", { name: "Remove x.pdf" });
  expect(fireEvent.mouseDown(cross), "a browser would move the focus").toBe(false);
  cross.click();
  expect(off).toHaveBeenCalledTimes(1);
});
