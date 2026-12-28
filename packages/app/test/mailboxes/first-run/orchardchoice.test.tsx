/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type ComponentProps } from "vitest";
import { Decide } from "../../../src/mailboxes/first-run/Decide.js";

vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const { createElement } = await import("react");
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return {
    ...actual,
    Page: (props: { children?: unknown; material?: unknown }) =>
      createElement("div", null, props.material, props.children),
  };
});
vi.mock("../../../src/doors/stage/DoorSheet.js", async () => {
  const { createElement } = await import("react");
  return { DoorSheet: (props: { children?: unknown }) => createElement("div", null, props.children) };
});
vi.mock("../../../src/text/Said.js", async () => {
  const { createElement } = await import("react");
  return { SaidWith: (props: { parts?: unknown }) => createElement("div", null, props.parts) };
});
vi.mock("../../../src/text/index.js", () => ({
  useText: () => ({ rich: (_key: string, values: { place: () => unknown }) => values.place() }),
}));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({
  stepTop: () => ({}),
  StepForm: () => null,
}));

type Props = ComponentProps<typeof Decide>;
const say = (path: string) => path;

function runFor(): Props["run"] {
  return {
    about: {
      sender: { name: "first sender", address: "first@example.com", held: 1, waiting: 1, since: "" },
    },
    wait: { awaiting: false, slow: false, retrying: false, retry: vi.fn() },
    decide: { sharedDomain: true, scope: "sender", setScope: vi.fn() },
    acts: { decide: vi.fn(), away: vi.fn() },
    mailbox: { id: "one" },
  } as unknown as Props["run"];
}

const menu = () => document.querySelector('[role="menu"][aria-label="onboarding.decidePlace"]');
const slot = () => document.querySelector<HTMLButtonElement>(".oh-slot");

let touchStyle: HTMLStyleElement;
beforeEach(() => {
  touchStyle = document.createElement("style");
  touchStyle.textContent = "* { --oh-touch: 1 }";
  document.head.append(touchStyle);
});
afterEach(() => {
  cleanup();
  touchStyle.remove();
  vi.clearAllMocks();
});

it("a keyboard press hands the keys to the first place in the menu, and files nothing", () => {
  const run = runFor();
  render(<Decide run={run} say={say} />);
  slot()?.focus();
  fireEvent.click(slot()!, { detail: 0 });
  expect(menu()).not.toBeNull();
  expect(menu()?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(document.querySelector(".oh-menu-item"));
  expect(run.acts.decide).not.toHaveBeenCalled();
});

it("a pointer press opens the menu and keeps the keys on the slot", () => {
  render(<Decide run={runFor()} say={say} />);
  slot()?.focus();
  fireEvent.click(slot()!, { detail: 1 });
  expect(menu()).not.toBeNull();
  expect(document.activeElement).toBe(slot());
});
