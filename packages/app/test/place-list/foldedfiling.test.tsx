/** @vitest-environment jsdom */
/** A verb that folded into More still says what it opens: Move carries its dialog, Read stays plain. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MouseEvent } from "react";
import { SelectionActions } from "../../src/place-list/SelectionFoot.js";

vi.mock("../../src/frame/commands.js", () => ({ useSelectionBar: () => undefined }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@ohmail/ui/mail", async () => {
  const { useLayoutEffect } = await import("react");
  interface BarStub {
    onFold: (ids: readonly string[]) => void;
    more: {
      label: string;
      onPress?: (at: HTMLElement, event: MouseEvent<HTMLButtonElement>) => void;
    };
  }
  return {
    SelectionBar: ({ onFold, more }: BarStub) => {
      useLayoutEffect(() => onFold(["move", "read"]), [onFold]);
      return (
        <button type="button" onClick={(event) => more.onPress?.(event.currentTarget, event)}>
          {more.label}
        </button>
      );
    },
  };
});

afterEach(cleanup);

function seat(verb: object) {
  const clear = vi.fn();
  const moveSpy = vi.fn();
  render(
    <SelectionActions
      selection={{ count: 2, clear }}
      verbs={[
        { id: "move", label: "Move", dialog: { id: "panel", open: false }, onPress: moveSpy, ...verb },
        { id: "read", label: "Read" },
      ]}
    />,
  );
  const more = screen.getByRole("button", { name: "actionMore" });
  more.focus();
  fireEvent.click(more);
  return { moveSpy };
}

it("a folded verb that opens a dialog says dialog in the menu, and one without metadata stays plain", () => {
  seat({});
  const move = screen.getByRole("menuitem", { name: "Move" });
  const read = screen.getByRole("menuitem", { name: "Read" });
  expect(move.getAttribute("aria-haspopup")).toBe("dialog");
  expect(read.hasAttribute("aria-haspopup")).toBe(false);
});

it("a press on the folded verb that opens the dialog hands the foot to it", () => {
  const { moveSpy } = seat({});
  fireEvent.click(screen.getByRole("menuitem", { name: "Move" }));
  expect(moveSpy).toHaveBeenCalledTimes(1);
  expect(moveSpy.mock.calls[0]![0]).toBe(document.querySelector(".pl-selection-foot"));
});
