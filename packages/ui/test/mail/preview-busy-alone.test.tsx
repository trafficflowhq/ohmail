/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTile } from "../../src/mail/Reading/FileTile.js";

afterEach(cleanup);

describe("FileTile says busy only for the press that is busy", () => {
  it("a busy save does not make an idle Preview say busy when the two presses differ", () => {
    const preview = vi.fn();
    const download = vi.fn();
    render(
      <FileTile
        kind="PDF"
        name="x.pdf"
        main={{ label: "Preview x.pdf", onPress: preview }}
        save={{ label: "Download x.pdf", busy: true, onPress: download }}
      />,
    );

    const previewButton = screen.getByRole("button", { name: "Preview x.pdf" });
    expect(previewButton.getAttribute("aria-busy")).toBeNull();
  });

  it("a busy Preview says busy while the save is idle", () => {
    const preview = vi.fn();
    const download = vi.fn();
    render(
      <FileTile
        kind="PDF"
        name="x.pdf"
        main={{ label: "Preview x.pdf", busy: true, onPress: preview }}
        save={{ label: "Download x.pdf", onPress: download }}
      />,
    );

    const previewButton = screen.getByRole("button", { name: "Preview x.pdf" });
    expect(previewButton.getAttribute("aria-busy")).toBe("true");
  });
});
