/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { RailModel } from "../../src/frame/contract.js";
import { createFeed } from "../../src/frame/feeds.js";
import { ListMenu } from "../../src/place-list/index.js";
import { draw, inWords } from "./lists-world.js";

/** A frame with no pull at all: the menu holds only what the place brings. */
const inner = {
  rail: createFeed<RailModel | null>({ groups: [], write: null, account: null, pull: null }),
} as unknown as FrameInner;

const menu = (items: Parameters<typeof ListMenu>[0]["items"]) => (
  <FrameContext.Provider value={inner}>
    <ListMenu label="List" items={items} />
  </FrameContext.Provider>
);

const trigger = () => screen.getByRole("button", { name: "List" });
const openItems = () => screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());

afterEach(() => cleanup());

describe("the list menu across an empty interval", () => {
  it("stays closed when the items vanish and come back", () => {
    const pressed: string[] = [];
    const view = draw(menu([{ label: "first verb", onPress: () => pressed.push("first") }]));
    fireEvent.click(trigger());
    expect(openItems()).toEqual(["first verb"]);
    view.rerender(inWords(menu([])));
    expect(screen.queryByRole("button", { name: "List" })).toBeNull();
    expect(pressed).toEqual([]);
    view.rerender(inWords(menu([{ label: "second verb", onPress: () => pressed.push("second") }])));
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
    fireEvent.click(trigger());
    expect(openItems()).toEqual(["second verb"]);
    fireEvent.click(screen.getByRole("menuitem"));
    expect(pressed).toEqual(["second"]);
  });

  it("shows the new verb when the items swap while open, and closing collapses the trigger", () => {
    const view = draw(menu([{ label: "first verb", onPress: () => undefined }]));
    fireEvent.click(trigger());
    view.rerender(inWords(menu([{ label: "second verb", onPress: () => undefined }])));
    expect(openItems()).toEqual(["second verb"]);
    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
  });
});
