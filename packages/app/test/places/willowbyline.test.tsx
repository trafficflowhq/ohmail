/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAddressList } from "@ohmail/app-logic/address";
import { AddressAbove, AddressList } from "../../src/address/index.js";
import { at, draw, msg, NO_HIT, pane, stamp, walkAt } from "./lists-world.js";
import { wideWindow } from "../ohbox/setup.js";

const route = ["Person", "xn--mller-kva.example"].join("@");
const shown = ["Person", "müller.example"].join("@");

function Address(props: { messages: EngineMessage[] }) {
  const [openId] = useState<string | null>(null);
  const model = useAddressList({
    ...walkAt(),
    entered: NO_HIT,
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
      <AddressList {...pane("address", { sub: route, open: openId })} />
    </AddressAbove>
  );
}

/* A name written as the whole address in capitals must still read as no name. */
const shouty: EngineMessage = {
  ...msg({ id: "note", from: "", fromAddress: route, date: at(4), subject: "Note" }),
  from: { name: route.toUpperCase(), address: route },
};

beforeEach(() => wideWindow());
afterEach(() => cleanup());

describe("a contact's rows read the same domain as its heading", () => {
  it("ignores a name that repeats the address in capitals, in both languages", () => {
    draw(<Address messages={[shouty]} />);
    expect(screen.getByRole("button", { name: `${shown}: Note` })).toBeTruthy();
    cleanup();
    draw(<Address messages={[shouty]} />, "de");
    expect(screen.getByRole("button", { name: `${shown}: Note` })).toBeTruthy();
  });

  it("keeps a real sender name", () => {
    const named = {
      ...msg({ id: "note", from: "Cedar", fromAddress: route, date: at(4), subject: "Note" }),
    };
    draw(<Address messages={[named]} />);
    expect(screen.getByRole("button", { name: "Cedar: Note" })).toBeTruthy();
  });
});
