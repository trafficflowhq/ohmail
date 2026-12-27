/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BodyText } from "../src/BodyText";

afterEach(cleanup);

const pending = (alt: string) => (
  <BodyText
    text=""
    rich={[
      { kind: "rich", attribution: false, spacing: "paragraph", children: [{ kind: "image", src: null, alt }] },
    ]}
  />
);

describe("a pending image speaks its alt text while loading", () => {
  it("names the placeholder image when the alt text is not blank", () => {
    const { getByRole, container } = render(pending("Gate 7"));
    const placeholder = getByRole("img", { name: "Gate 7" });
    expect(placeholder.className).toContain("msg-img-placeholder");
    expect(container.querySelector("img")).toBeNull();
  });

  it("stays silent for a blank alt text, as before", () => {
    const { container, rerender } = render(pending("Gate 7"));
    rerender(pending(""));
    expect(container.querySelector('[role="img"]')).toBeNull();
    const placeholder = container.querySelector(".msg-img-placeholder");
    expect(placeholder).not.toBeNull();
    expect(placeholder!.getAttribute("aria-hidden")).toBe("true");
  });
});