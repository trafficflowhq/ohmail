/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { Decide } from "../../../src/mailboxes/first-run/Decide.js";
import { useDecide, type DecideInput } from "@ohmail/app-logic/mailboxes/first-run/use-decide";

vi.mock("@ohmail/ui/base", async () => {
  const { createElement } = await import("react");
  const press = (props: { onPress?: () => void; children?: unknown }) =>
    createElement("button", { onClick: props.onPress }, props.children);
  const actsBox = (acts: unknown) => createElement("div", { "data-testid": "acts" }, acts);
  return {
    Page: (props: { material: unknown; children?: unknown; acts?: unknown }) =>
      createElement("div", null, props.material, props.children, actsBox(props.acts)),
    Avatar: () => null,
    Button: press,
    Menu: (props: { children?: unknown }) => createElement("div", null, props.children),
    MenuItem: press,
    RadioLines: (props: { onChange: (value: string) => void }) =>
      createElement("button", { onClick: () => props.onChange("domain") }, "domain"),
    Slot: () => null,
    Tag: () => null,
  };
});
vi.mock("../../../src/doors/stage/DoorSheet.js", () => ({ DoorSheet: () => null }));
vi.mock("../../../src/text/Said.js", () => ({ SaidWith: () => null }));
vi.mock("../../../src/text/index.js", () => ({ useText: () => ({ rich: () => "" }) }));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({ stepTop: () => ({}), StepForm: () => null }));

afterEach(() => cleanup());
const say = (key: string) => key;
type Mailbox = DecideInput["mailboxId"];
type Sender = NonNullable<DecideInput["sender"]>;

function senderFor(address: string, decide: () => void): Sender {
  return { name: "held one", address, held: 1, waiting: 1, since: "", decide } as unknown as Sender;
}
/** The real useDecide over a synthetic sender, fed into the real Decide step. */
function Show({ mailboxId, sender }: { mailboxId: string; sender: Sender }) {
  const decided = useDecide({ mailboxId: mailboxId as unknown as Mailbox, sender, takeover: null });
  const run = {
    about: { sender },
    wait: { awaiting: false, slow: false, retrying: false, retry: vi.fn() },
    decide: { sharedDomain: decided.sharedDomain, scope: decided.scope, setScope: decided.setScope },
    acts: { decide: decided.decide, away: vi.fn() },
    mailbox: { id: mailboxId },
  } as unknown as ComponentProps<typeof Decide>["run"];
  return <Decide run={run} say={say} />;
}
function chooseSpamForDomain(): void {
  fireEvent.click(screen.getByRole("button", { name: "domain" }));
  fireEvent.click(screen.getByRole("button", { name: "screener.pileSpam" }));
}
function pressPrimary(): void {
  fireEvent.click(within(screen.getByTestId("acts")).getAllByRole("button")[0]!);
}

it("a first-run scope and place chosen for one sender stay with that sender, not the next one", () => {
  const decideAlpha = vi.fn();
  const decideBeta = vi.fn();
  const show = (address: string, decide: () => void) => (
    <Show mailboxId="one" sender={senderFor(address, decide)} />
  );
  const view = render(show("first@alpha.example", decideAlpha));
  chooseSpamForDomain();
  view.rerender(show("second@beta.example", decideBeta));
  pressPrimary();
  expect(decideBeta).toHaveBeenCalledTimes(1);
  expect(decideBeta).toHaveBeenCalledWith("ohbox", { scope: "sender", markRead: false });
  expect(decideAlpha).not.toHaveBeenCalled();
});

it("a choice is not found again when the first sender comes back", () => {
  const decideAlpha = vi.fn();
  const show = (address: string, decide: () => void) => (
    <Show mailboxId="one" sender={senderFor(address, decide)} />
  );
  const view = render(show("first@alpha.example", decideAlpha));
  chooseSpamForDomain();
  view.rerender(show("second@beta.example", vi.fn()));
  view.rerender(show("first@alpha.example", decideAlpha));
  pressPrimary();
  expect(decideAlpha).toHaveBeenCalledWith("ohbox", { scope: "sender", markRead: false });
});

it("a first-run scope and place chosen in one mailbox do not carry into another mailbox", () => {
  const decideFirst = vi.fn();
  const decideSecond = vi.fn();
  const show = (mailboxId: string, decide: () => void) => (
    <Show mailboxId={mailboxId} sender={senderFor("same@alpha.example", decide)} />
  );
  const view = render(show("one", decideFirst));
  chooseSpamForDomain();
  view.rerender(show("two", decideSecond));
  pressPrimary();
  expect(decideSecond).toHaveBeenCalledTimes(1);
  expect(decideSecond).toHaveBeenCalledWith("ohbox", { scope: "sender", markRead: false });
  expect(decideFirst).not.toHaveBeenCalled();
});

it("a fresh sender object at the same address and mailbox keeps the sender's own scope and place", () => {
  const decideSpy = vi.fn();
  const show = () => <Show mailboxId="one" sender={senderFor("same@alpha.example", decideSpy)} />;
  const view = render(show());
  chooseSpamForDomain();
  view.rerender(show());
  pressPrimary();
  expect(decideSpy).toHaveBeenCalledTimes(1);
  expect(decideSpy).toHaveBeenCalledWith("spam", { scope: "domain", markRead: false });
});
