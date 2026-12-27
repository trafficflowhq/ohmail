/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { SavedOhboxList, type SavedOhbox } from "../src/ohbox/SavedOhbox.js";

afterEach(() => {
  cleanup();
});

function savedWith(preview: string): SavedOhbox {
  return {
    atTop: true,
    anchor: { id: "a", offset: 0 },
    groups: [
      {
        label: "New",
        heading: false,
        rows: [{ id: "a", who: "Ada", subject: "Notes", preview, when: "Today" }],
      },
    ],
  };
}

function paint(preview: string): string | null {
  const saved = savedWith(preview);
  render(
    <SavedOhboxList
      saved={saved}
      title="Ohbox"
      startup={{ launch: { saved, pressed: null }, save: vi.fn() }}
    />,
  );
  return document.querySelector(".oh-row-preview")?.textContent ?? null;
}

describe("a saved row keeps its literal example when the desktop ohbox reopens", () => {
  it.each(["Write &lt; here", "Show &#65; here"])(
    "paints the stored %s exactly as painted before",
    (preview) => {
      expect(paint(preview)).toBe(preview);
      expect(document.querySelector('.oh-row[data-message-id="a"]')).not.toBeNull();
    },
  );

  it("keeps a plain ampersand unchanged", () => {
    expect(paint("A & B")).toBe("A & B");
  });
});
