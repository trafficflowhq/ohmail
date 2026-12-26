/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BodyText } from "../src/BodyText";

const longText = "a".repeat(65_536) + "tail";

afterEach(cleanup);

describe("focus after asking for the next page", () => {
  it("moves focus to the new page when the press came from the focused paging button", () => {
    const { container } = render(<BodyText text={longText} />);
    const button = container.querySelector<HTMLButtonElement>("button.msg-page-more");
    expect(button).not.toBeNull();
    button?.focus();
    fireEvent.click(button!);
    const pages = container.querySelectorAll(".msg-page");
    expect(pages).toHaveLength(2);
    const second = pages[1] as HTMLElement;
    expect(second.textContent).toContain("tail");
    expect(second.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(second);
    expect(container.querySelector("button.msg-page-more")).toBeNull();
  });

  it("leaves focus with another control when the paging button was not focused", () => {
    const { container } = render(
      <div>
        <input aria-label="other field" />
        <BodyText text={longText} />
      </div>,
    );
    const input = container.querySelector<HTMLInputElement>("input")!;
    const button = container.querySelector<HTMLButtonElement>("button.msg-page-more")!;
    input.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(input);
    const second = container.querySelectorAll(".msg-page")[1] as HTMLElement;
    expect(second.textContent).toContain("tail");
  });
});