/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { OhboxRowAsk } from "../../src/ohbox/OhboxRowAsk.js";

vi.mock("../../src/folder/move-into.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/folder/move-into.js")>()),
  useConversationMovePicker: vi.fn(),
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/app-logic/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/consent")>()),
  useScreenerAcknowledgements: () => ({}),
}));

const { useConversationMovePicker } = await import("../../src/folder/move-into.js");

const letter = { id: "one" } as unknown as EngineMessage;

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.mocked(useConversationMovePicker).mockReset();
});

function stand(ask: boolean) {
  const button = document.createElement("button");
  document.body.append(button);
  const act = vi.fn();
  const onClose = vi.fn();
  render(
    <OhboxRowAsk ask={ask ? { kind: "move", letter, act } : null} row={() => button} onClose={onClose} />,
  );
  return { act, onClose, button };
}

it("names the move list as a menu of the four places when the letter has no folders", () => {
  vi.mocked(useConversationMovePicker).mockReturnValue(undefined);
  const { act, onClose, button } = stand(true);
  const menu = within(screen.getByRole("dialog", { name: "moveLabel" })).getByRole("menu", {
    name: "moveLabel",
  });
  expect(within(menu).getAllByRole("menuitem")).toHaveLength(4);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "reads" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(act).toHaveBeenCalledTimes(1);
  expect(act).toHaveBeenCalledWith("move:reads");
  button.remove();
});

it("holds the letter's folders in the same menu and moves without a place action", () => {
  const choose = vi.fn();
  vi.mocked(useConversationMovePicker).mockReturnValue({
    folders: [{ id: "work", name: "Work" }],
    choose,
  });
  const { act, button } = stand(true);
  const menu = within(screen.getByRole("dialog", { name: "moveLabel" })).getByRole("menu", {
    name: "moveLabel",
  });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Work" }));
  expect(choose).toHaveBeenCalledTimes(1);
  expect(choose).toHaveBeenCalledWith("work");
  expect(act).not.toHaveBeenCalled();
  button.remove();
});
