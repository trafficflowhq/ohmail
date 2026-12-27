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

/* A mailer that repeats the encoded address as the name must not beat the decoded heading. */
const repeated: EngineMessage = {
  ...msg({ id: "note", from: "", fromAddress: route, date: at(4), subject: "Note" }),
  from: { name: route, address: route },
};

beforeEach(() => wideWindow());
afterEach(() => cleanup());

describe("a contact's rows read the same domain as its heading", () => {
  it("decodes a name that only repeats the encoded address, in both languages", () => {
    draw(<Address messages={[repeated]} />);
    expect(screen.getByRole("button", { name: `${shown}: Note` })).toBeTruthy();
    cleanup();
    draw(<Address messages={[repeated]} />, "de");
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
