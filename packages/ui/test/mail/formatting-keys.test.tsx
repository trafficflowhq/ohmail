/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerMarks } from "../../src/mail/index.js";

afterEach(cleanup);

it("moves one tab stop through the available formatting buttons without changing the text", () => {
  const onPress = vi.fn();
  render(
    <ComposerMarks
      label="Formatting"
      groups={[
        [
          { id: "bold", label: "Bold", onPress },
          { id: "italic", label: "Italic", disabled: true },
        ],
        [
          { id: "link", label: "Link", onPress },
          { id: "list", label: "List", onPress },
        ],
      ]}
    />,
  );
  const button = (name: string) => screen.getByRole("button", { name });
  const stops = () => screen.getAllByRole("button").filter((item) => item.tabIndex === 0);
  button("Bold").focus();
  fireEvent.keyDown(button("Bold"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(button("Link"));
  expect(stops()).toEqual([button("Link")]);
  fireEvent.keyDown(button("Link"), { key: "ArrowLeft" });
  expect(document.activeElement).toBe(button("Bold"));
  fireEvent.keyDown(button("Bold"), { key: "End" });
  expect(document.activeElement).toBe(button("List"));
  fireEvent.keyDown(button("List"), { key: "Home" });
  expect(document.activeElement).toBe(button("Bold"));
  expect(onPress).not.toHaveBeenCalled();
});
