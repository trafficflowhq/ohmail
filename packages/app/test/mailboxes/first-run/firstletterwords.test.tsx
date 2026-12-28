/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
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
vi.mock("../../../src/doors/stage/DoorSheet.js", async () => {
  const { createElement } = await import("react");
  return {
    DoorSheet: (props: { children?: unknown }) => createElement("div", null, props.children),
  };
});
vi.mock("../../../src/text/Said.js", () => ({ SaidWith: () => null }));
vi.mock("../../../src/text/index.js", () => ({ useText: () => ({ rich: () => "" }) }));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({ stepTop: () => ({}), StepForm: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type Props = ComponentProps<typeof Decide>;
const say = (path: string) => path;

/** A run with the sender's newest letter as given, so the held block renders subject and beginning. */
function runFor(letter: { subject: string; begins: string }): Props["run"] {
  return {
    about: {
      sender: {
        name: "first sender",
        address: "first@example.com",
        held: 1,
        waiting: 1,
        since: "",
        letter,
      },
    },
    wait: { awaiting: false, slow: false, retrying: false, retry: vi.fn() },
    decide: { sharedDomain: true, scope: "sender", setScope: vi.fn() },
    acts: { decide: vi.fn(), away: vi.fn() },
    mailbox: { id: "one" },
  } as unknown as Props["run"];
}

const zeroWidth = String.fromCharCode(0x200b);
const subject = () => document.querySelector(".mbx-run-subject");
const begins = () => document.querySelector(".mbx-run-begins");

it("a subject of one invisible mark reads as no subject and its invisible beginning is left out", () => {
  render(<Decide run={runFor({ subject: zeroWidth, begins: zeroWidth })} say={say} />);
  expect(subject()?.textContent).toBe("onboarding.decideNoSubject");
  expect(begins()).toBeNull();
});

it("a subject of three spaces reads as no subject and a beginning of three spaces is left out", () => {
  render(<Decide run={runFor({ subject: "   ", begins: "   " })} say={say} />);
  expect(subject()?.textContent).toBe("onboarding.decideNoSubject");
  expect(begins()).toBeNull();
});

it("a visible subject and beginning stay exactly as written", () => {
  render(<Decide run={runFor({ subject: "Meeting", begins: " At noon" })} say={say} />);
  expect(subject()?.textContent).toBe("Meeting");
  expect(begins()?.textContent).toBe(" At noon");
});
