/** @vitest-environment jsdom */
/** The Resurface verb over picked letters says whether its chooser stands, as every control that opens a menu does. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LettersActions } from "../../src/place-list/MailSelectionFoot.js";

vi.mock("../../src/frame/commands.js", () => ({
  useSelectionBar: () => undefined,
  useFrame: () => ({ host: { engine: {} }, plan: { device: "desktop" } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("../../src/place-list/use-forward-selection.js", () => ({ useForwardSelection: () => null }));
vi.mock("../../src/tags/preference.js", () => ({ useTagsPreference: () => ({ enabled: false }) }));
vi.mock("../../src/tags/TagPicker.js", () => ({ TagPicker: () => null }));
vi.mock("../../src/frame/room.js", () => ({ useResurfaceTime: () => ({}) }));
vi.mock("../../src/reader/actions/ResurfaceMenu.js", () => ({
  ResurfaceMenu: ({ onClose }: { onClose: () => void }) => (
    <div role="menu">
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ useMirror: () => undefined, awaitsReplyCopy: () => false }));
vi.mock("@ohmail/app-logic/consent", () => ({
  useScreenerAcknowledgements: () => ({ has: () => false }),
}));

afterEach(cleanup);

function seat() {
  const resurface = vi.fn(() => true);
  render(
    <LettersActions
      selection={{ ids: ["a", "b"], count: 2, clear: vi.fn() }}
      resurface={resurface}
      verbs={[
        { id: "resurface", label: "Resurface" },
        { id: "read", label: "Read" },
      ]}
    />,
  );
  return resurface;
}

it("the Resurface button says the menu it opens, shut, open, and shut again", () => {
  const resurface = seat();
  const verb = screen.getByRole("button", { name: "Resurface" });
  expect(verb.getAttribute("aria-haspopup")).toBe("menu");
  expect(verb.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(verb);
  expect(screen.getByRole("menu")).not.toBeNull();
  expect(verb.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(verb.getAttribute("aria-expanded")).toBe("false");
  expect(resurface).not.toHaveBeenCalled();
});

it("Read stays a plain press, and Resurface keeps its key without the visible caret", () => {
  seat();
  const read = screen.getByRole("button", { name: "Read" });
  expect(read.hasAttribute("aria-haspopup")).toBe(false);
  expect(read.hasAttribute("aria-expanded")).toBe(false);
  const verb = screen.getByRole("button", { name: "Resurface" });
  expect(verb.hasAttribute("data-opens")).toBe(false);
  expect(verb.getAttribute("aria-keyshortcuts")).toBe("b");
});
