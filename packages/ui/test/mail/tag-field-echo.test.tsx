/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/base/index.js";
import { TagLine } from "../../src/mail/Settings/TagLine.js";

afterEach(cleanup);

describe("TagLine's duplicate-name refusal", () => {
  it("is said by one live region alone, the field's, and the field is then invalid", () => {
    const typed = vi.fn();
    const view = (refusal?: string) => (
      <TagLine
        hue={150}
        field={{ label: "New tag", value: "Clay", onChange: typed }}
        refusal={refusal}
        acts={
          <Button kind="two" size="s">
            Add
          </Button>
        }
      />
    );
    const { rerender } = render(view());
    const field = screen.getByRole("textbox", { name: "New tag" }) as HTMLInputElement;
    field.focus();
    expect(document.activeElement).toBe(field);
    rerender(view("Already used"));
    const refusal = screen.getByText("Already used");
    const live: Element[] = [];
    for (let node: Element | null = refusal; node; node = node.parentElement) {
      if (node.getAttribute("aria-live")) live.push(node);
    }
    expect(live.length).toBe(1);
    expect(live[0].classList.contains("oh-field")).toBe(true);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const said = document.getElementById(field.getAttribute("aria-describedby")!);
    expect(said?.textContent).toBe("Already used");
    expect(document.activeElement).toBe(field);
  });

  it("leaves nothing said once the refusal clears", () => {
    const typed = vi.fn();
    const { rerender } = render(
      <TagLine
        hue={150}
        field={{ label: "New tag", value: "Clay", onChange: typed }}
        refusal="Already used"
        acts={
          <Button kind="two" size="s">
            Add
          </Button>
        }
      />,
    );
    const field = screen.getByRole("textbox", { name: "New tag" }) as HTMLInputElement;
    field.focus();
    rerender(
      <TagLine
        hue={150}
        field={{ label: "New tag", value: "Clay", onChange: typed }}
        acts={
          <Button kind="two" size="s">
            Add
          </Button>
        }
      />,
    );
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText("Already used")).toBeNull();
  });
});
