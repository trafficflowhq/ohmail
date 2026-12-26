/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { LaterMenu } from "../../src/reader/actions/LaterMenu.js";

vi.mock("@ohmail/app-logic/keys", () => ({ useBinding: () => null }));
vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/ui/base")>();
  return {
    ...real,
    /* The wrapper's positioning and anchoring play no part here: show its children directly. */
    Menu: ({ children }: { children?: ReactNode }) => <>{children}</>,
  };
});

const words = {
  later: "Later",
  aside: "Park",
  resurface: "Resurface",
} as ComponentProps<typeof LaterMenu>["words"];

function mount(filed: "reply_later" | "bubbled_up") {
  const close = vi.fn();
  const setMenu = vi.fn();
  const act = vi.fn();
  const verbs = { filed, pendingReplyCopy: false, act } as ComponentProps<typeof LaterMenu>["verbs"];
  render(
    <LaterMenu open anchor={{ current: null }} close={close} words={words} verbs={verbs} setMenu={setMenu} />,
  );
  return { setMenu, act };
}

afterEach(cleanup);

it("Resurface says it opens another menu before choosing a time", () => {
  const { setMenu, act } = mount("reply_later");
  const resurface = screen.getByRole("menuitemradio", { name: "Resurface" });
  expect(resurface.getAttribute("aria-haspopup")).toBe("menu");
  expect(resurface.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(resurface);
  expect(setMenu).toHaveBeenCalledTimes(1);
  expect(setMenu).toHaveBeenCalledWith("resurface");
  expect(act).not.toHaveBeenCalled();
});

it("Later stays checked, opens nothing, and files as Later", () => {
  const { act } = mount("reply_later");
  const later = screen.getByRole("menuitemradio", { name: "Later" });
  expect(later.getAttribute("aria-checked")).toBe("true");
  expect(later.hasAttribute("aria-haspopup")).toBe(false);
  fireEvent.click(later);
  expect(act).toHaveBeenCalledWith("later");
});
