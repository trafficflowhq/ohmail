/** @vitest-environment jsdom */
/** The move verb over picked mail says what it opens: a dialog, open or shut, and which one. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { MailSelectionFoot } from "../../src/place-list/MailSelectionFoot.js";

vi.mock("../../src/frame/commands.js", () => ({
  useSelectionBar: () => undefined,
  useFrame: () => ({ host: { engine: {} }, plan: { device: "desktop" } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("../../src/place-list/use-forward-selection.js", () => ({ useForwardSelection: () => null }));
vi.mock("../../src/tags/preference.js", () => ({ useTagsPreference: () => ({ enabled: false }) }));
vi.mock("../../src/tags/TagPicker.js", () => ({ TagPicker: () => null }));
vi.mock("@ohmail/app-logic/reader", () => ({ useMirror: () => undefined, awaitsReplyCopy: () => false }));
vi.mock("@ohmail/app-logic/consent", () => ({
  useScreenerAcknowledgements: () => ({ has: () => false }),
}));

afterEach(cleanup);

type FootProps = ComponentProps<typeof MailSelectionFoot>;

function seat(moveToFolder?: (anchor: HTMLElement) => void) {
  const clear = vi.fn();
  const run = vi.fn(() => true);
  render(
    <MailSelectionFoot
      {...({
        selection: { active: true, ids: ["a"], count: 1, clear } as FootProps["selection"],
        verbs: { bulkVerbs: { run } } as FootProps["verbs"],
        moveToFolder,
      } as FootProps)}
    />,
  );
  return screen.getByRole("button", { name: "actionMove" });
}

const moveDialog = () => screen.queryByRole("dialog", { name: "moveLabel" });

it("the move button says the dialog it opens, and Escape takes the name off again", () => {
  const move = seat();
  expect(move.getAttribute("aria-haspopup")).toBe("dialog");
  expect(move.getAttribute("aria-expanded")).toBe("false");
  expect(move.hasAttribute("aria-controls")).toBe(false);
  fireEvent.click(move);
  const dialog = moveDialog();
  expect(dialog).not.toBeNull();
  expect(dialog!.id.length).toBeGreaterThan(0);
  expect(move.getAttribute("aria-expanded")).toBe("true");
  expect(move.getAttribute("aria-controls")).toBe(dialog!.id);
  fireEvent.keyDown(dialog!, { key: "Escape" });
  expect(move.getAttribute("aria-expanded")).toBe("false");
  expect(move.hasAttribute("aria-controls")).toBe(false);
  expect(moveDialog()).toBeNull();
});

it("with a folder override the button opens no local dialog and hands the press on", () => {
  const moveToFolder = vi.fn();
  const move = seat(moveToFolder);
  expect(move.hasAttribute("aria-haspopup")).toBe(false);
  expect(move.hasAttribute("aria-expanded")).toBe(false);
  fireEvent.click(move);
  expect(moveToFolder).toHaveBeenCalledTimes(1);
  expect(moveToFolder.mock.calls[0]?.[0]).toBe(move);
  expect(moveDialog()).toBeNull();
});
