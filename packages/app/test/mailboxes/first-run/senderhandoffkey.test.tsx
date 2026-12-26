/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { Decide } from "../../../src/mailboxes/first-run/Decide.js";

vi.mock("@ohmail/ui/base", async () => {
  const { createElement } = await import("react");
  const empty = () => null;
  return {
    Page: (props: { material: unknown }) => createElement("div", null, props.material),
    Avatar: empty,
    Button: empty,
    Menu: empty,
    MenuItem: empty,
    RadioLines: empty,
    Slot: empty,
    Tag: empty,
  };
});
vi.mock("../../../src/doors/stage/DoorSheet.js", () => ({ DoorSheet: () => null }));
vi.mock("../../../src/text/Said.js", () => ({ SaidWith: () => null }));
vi.mock("../../../src/text/index.js", () => ({ useText: () => ({ rich: () => "" }) }));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({ stepTop: () => ({}), StepForm: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type Props = ComponentProps<typeof Decide>;
const decideSpy = vi.fn();
const say = (path: string) => path;

/** A minimal run: the decide step reads the sender, the wait, the decide shape, the mailbox and the verbs. */
function runFor(address: string, mailboxId: string): Props["run"] {
  return {
    about: { sender: { name: address, address, held: 1, waiting: 1, since: "", decide: decideSpy } },
    wait: { awaiting: false, slow: false, retrying: false, retry: vi.fn() },
    decide: { sharedDomain: true, scope: "sender", setScope: vi.fn() },
    acts: { decide: decideSpy, away: vi.fn() },
    mailbox: { id: mailboxId },
  } as unknown as Props["run"];
}

it("a handover to another sender or mailbox drops a pending s, so the next sender is not filed by a leftover prefix", () => {
  const show = (address: string, mailboxId: string) => <Decide run={runFor(address, mailboxId)} say={say} />;
  const view = render(show("A", "one"));
  const group = () => screen.getByRole("group");

  // Sender A to B inside the same step: the pending s must not carry into B.
  fireEvent.keyDown(group(), { key: "s" });
  view.rerender(show("B", "one"));
  fireEvent.keyDown(group(), { key: "x" });
  expect(decideSpy).not.toHaveBeenCalled();

  // Same sender, another mailbox: the pending s must not carry into the new mailbox either.
  fireEvent.keyDown(group(), { key: "s" });
  view.rerender(show("B", "two"));
  fireEvent.keyDown(group(), { key: "x" });
  expect(decideSpy).not.toHaveBeenCalled();

  // A fresh sender object with unchanged primitives keeps the prefix: s then r files reads, once.
  fireEvent.keyDown(group(), { key: "s" });
  view.rerender(show("B", "two"));
  fireEvent.keyDown(group(), { key: "r" });
  expect(decideSpy).toHaveBeenCalledTimes(1);
  expect(decideSpy).toHaveBeenCalledWith("reads", false);
});
