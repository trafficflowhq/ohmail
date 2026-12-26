/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAddressList } from "@ohmail/app-logic/address";
import type { MessageAction } from "@ohmail/app-logic/press/actions";
import { AddressAbove, AddressList } from "../../src/address/index.js";
import { at, draw, msg, NO_HIT, pane, stamp, walkAt } from "./lists-world.js";
import { wideWindow } from "../ohbox/setup.js";

const route = "p@ex.test";

function Address(props: { messages: EngineMessage[] }) {
  const model = useAddressList({
    openId: null,
    open: () => {},
    markSeen: () => true,
    act: (_action: MessageAction, _m: EngineMessage) => {},
    entered: NO_HIT,
    ...walkAt(),
    stamp,
    address: route,
    messages: props.messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    back: null,
  });
  return (
    <AddressAbove model={model}>
      <AddressList {...pane("address", { sub: route, open: null })} />
      <div data-testid="column" />
    </AddressAbove>
  );
}

beforeEach(() => wideWindow());
afterEach(() => cleanup());

describe("a contact's incoming row names the letter even when the display name is blank", () => {
  it("falls back to the address for an empty or space-only from.name", () => {
    const mail = [
      {
        ...msg({ id: "in-one", from: "x", fromAddress: route, date: at(4), subject: "Note" }),
        from: { name: "", address: route },
      },
      {
        ...msg({ id: "in-two", from: "y", fromAddress: route, date: at(3), subject: "Map" }),
        from: { name: "   ", address: route },
      },
    ];
    draw(<Address messages={mail} />);
    expect(screen.getByRole("button", { name: "p@ex.test: Note" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "p@ex.test: Map" })).toBeTruthy();
  });

  it("keeps a real display name on the incoming row", () => {
    const mail = [msg({ id: "in-three", from: "Oak", fromAddress: route, date: at(2), subject: "Trip" })];
    draw(<Address messages={mail} />);
    expect(screen.getByRole("button", { name: "Oak: Trip" })).toBeTruthy();
  });
});
