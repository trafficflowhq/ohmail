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

const note: EngineMessage = {
  ...msg({ id: "note", from: "", fromAddress: route, date: at(4), subject: "Note" }),
  from: { name: null, address: route },
};
const map: EngineMessage = {
  ...msg({ id: "map", from: "Me", fromAddress: "me@ex.test", date: at(3), subject: "Map" }),
  to: [{ name: null, address: route }],
};

beforeEach(() => wideWindow());
afterEach(() => cleanup());

describe("a contact page names an encoded domain in readable form", () => {
  it("shows the decoded address as the heading and in both rows, in both languages", () => {
    draw(<Address messages={[note, map]} />);
    expect(screen.getByRole("heading", { name: shown, level: 1 })).toBeTruthy();
    expect(screen.getByRole("button", { name: `${shown}: Note` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `To ${shown}: Map` })).toBeTruthy();
    cleanup();
    draw(<Address messages={[note, map]} />, "de");
    expect(screen.getByRole("heading", { name: shown, level: 1 })).toBeTruthy();
    expect(screen.getByRole("button", { name: `${shown}: Note` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `An ${shown}: Map` })).toBeTruthy();
  });

  it("keeps a real sender name as the heading and in its row", () => {
    const named = {
      ...msg({ id: "note", from: "Cedar", fromAddress: route, date: at(4), subject: "Note" }),
    };
    draw(<Address messages={[named]} />);
    expect(screen.getByRole("heading", { name: "Cedar", level: 1 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cedar: Note" })).toBeTruthy();
  });
});
