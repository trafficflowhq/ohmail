/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FileTile } from "../../src/mail/Reading/FileTile.js";

afterEach(cleanup);

describe("FileTile size on the download arrow", () => {
  it("the download arrow describes itself with the same size as the preview button of its own tile", () => {
    render(
      <>
        <FileTile
          kind="PDF"
          name="invoice.pdf"
          size="81 KB"
          main={{ label: "Preview invoice.pdf" }}
          save={{ label: "Download invoice.pdf" }}
        />
        <FileTile
          kind="PDF"
          name="invoice.pdf"
          size="245 KB"
          main={{ label: "Preview invoice.pdf" }}
          save={{ label: "Download invoice.pdf" }}
        />
      </>,
    );

    for (const size of ["81 KB", "245 KB"]) {
      const preview = screen.getByRole("button", { name: "Preview invoice.pdf", description: size });
      const download = screen.getByRole("button", { name: "Download invoice.pdf", description: size });
      const previewDescribedBy = preview.getAttribute("aria-describedby");
      expect(previewDescribedBy).toBeTruthy();
      expect(download.getAttribute("aria-describedby")).toBe(previewDescribedBy);
      expect(document.getElementById(previewDescribedBy ?? "missing")?.textContent).toBe(size);
    }
  });

  it("a tile without a size leaves its download arrow without a description", () => {
    render(
      <FileTile
        kind="PDF"
        name="invoice.pdf"
        main={{ label: "Preview invoice.pdf" }}
        save={{ label: "Download invoice.pdf" }}
      />,
    );

    const download = screen.getByRole("button", { name: "Download invoice.pdf" });
    expect(download.getAttribute("aria-describedby")).toBeNull();
  });
});
