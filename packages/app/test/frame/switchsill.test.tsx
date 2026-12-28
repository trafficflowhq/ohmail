/** @vitest-environment jsdom */
/**
 * THE NEW WINDOW MENU OF THE SWITCH KEEPS ITS CLOSING. Once the built-in switch stands no more — the calendar offer
 * withdrawn, or the window no longer supported — the menu it opened is over, and it does not come back when the
 * support returns. A second press opens a new one.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProductSwitch } from "../../src/frame/ProductSwitch.js";

const ground = vi.hoisted(() => ({ wide: true, offered: true }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    product: "mail",
    previousProduct: null,
    commands: { switchProduct: () => undefined },
    host: {
      capabilities: { products: "both" },
      features: { calendar: { useSwitchOffered: () => ground.offered } },
    },
  }),
}));
vi.mock("../../src/frame/windows.js", () => ({
  useOpenWindow: () => (ground.wide ? { label: "Open" } : null),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/ui/mail", async () => {
  const { createElement } = await import("react");
  type Made = { onWindowMenu?: (to: string, event: { preventDefault(): void }) => void };
  return {
    Switcher: (props: Made) =>
      createElement(
        "button",
        {
          type: "button",
          onClick: (event: { preventDefault(): void }) => props.onWindowMenu?.("cal", event),
        },
        "the switch",
      ),
  };
});
vi.mock("../../src/frame/ContextMenu.js", async () => {
  const { createElement } = await import("react");
  return { MailRowMenu: () => createElement("aside", { role: "menu" }) };
});

const shell = () => <ProductSwitch kind="pair" />;
const menu = () => document.querySelector("aside");

const backToWide = () => {
  ground.wide = true;
  ground.offered = true;
};
beforeEach(backToWide);
afterEach(() => {
  cleanup();
  backToWide();
});

it("a menu that lost its window stays closed when the window returns", () => {
  const view = render(shell());
  fireEvent.click(screen.getByRole("button", { name: "the switch" }));
  expect(menu(), "the menu opened").toBeTruthy();
  view.rerender(shell());
  expect(menu(), "an unchanged render kept the menu").toBeTruthy();
  ground.wide = false;
  view.rerender(shell());
  expect(menu(), "no window, no menu").toBeNull();
  ground.wide = true;
  view.rerender(shell());
  expect(menu(), "the menu came back with the window").toBeNull();
});

it("a switch withdrawn and offered again waits for a new press", () => {
  const view = render(shell());
  fireEvent.click(screen.getByRole("button", { name: "the switch" }));
  expect(menu(), "the menu opened").toBeTruthy();
  ground.offered = false;
  view.rerender(shell());
  expect(menu(), "no switch, no menu").toBeNull();
  expect(screen.queryByRole("button"), "the switch itself left too").toBeNull();
  ground.offered = true;
  view.rerender(shell());
  expect(menu(), "the menu came back with the switch").toBeNull();
  expect(screen.getByRole("button", { name: "the switch" })).toBeTruthy();
});
