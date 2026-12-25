/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAddressList } from "@ohmail/app-logic/address";
import type { MessageAction } from "@ohmail/app-logic/press/actions";
import { AddressAbove, AddressList } from "../../src/address/index.js";
import { at, draw, msg, NO_HIT, pane, stamp, walkAt } from "./lists-world.js";
import { wideWindow } from "../ohbox/setup.js";

interface Seen {
  marked: Array<{ ids: string[]; unread: boolean }>;
  acted: Array<[MessageAction, string]>;
}

/** The seat as the list tests build it: the columns that stand, the open letter as the route holds it. */
function useSeat(seen: Seen) {
  const [openId, open] = useState<string | null>(null);
  return {
    openId,
    open,
    markSeen: (ids: string[], unread: boolean) => {
      seen.marked.push({ ids, unread });
      return true;
    },
    act: (action: MessageAction, m: EngineMessage) => seen.acted.push([action, m.id]),
    entered: NO_HIT,
    ...walkAt(),
    stamp,
  };
}

const fresh = (): Seen => ({ marked: [], acted: [] });

const route = "p@ex.test";

function Address(props: { messages: EngineMessage[]; address?: string }) {
  const seat = useSeat(fresh());
  const address = props.address ?? route;
  const model = useAddressList({
    ...seat,
    address,
    messages: props.messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    back: null,
  });
  return (
    <AddressAbove model={model}>
      <AddressList {...pane("address", { sub: address, open: seat.openId })} />
      <div data-testid="column" />
    </AddressAbove>
  );
}

beforeEach(() => wideWindow());
afterEach(() => cleanup());

describe("a contact's row says which side the letter is on", () => {
  it("holds a padded incoming sender on the sender side, also when the padding is only on the route", () => {
    const padded = {
      ...msg({ id: "in", from: "Cedar", fromAddress: route, date: at(4), subject: "incoming note" }),
      from: { name: "Cedar", address: " P@ex.test " },
    };
    draw(<Address messages={[padded]} />);
    expect(screen.getByRole("button", { name: "Cedar: incoming note" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("To Cedar");
    expect(document.body.textContent).not.toContain("An Cedar");
    cleanup();
    const clean = {
      ...msg({ id: "in", from: "Cedar", fromAddress: route, date: at(4), subject: "incoming note" }),
      from: { name: "Cedar", address: route },
    };
    draw(<Address messages={[clean]} address=" p@ex.test " />);
    expect(screen.getByRole("button", { name: "Cedar: incoming note" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("To Cedar");
  });

  it("keeps a row sent to them as addressed to them, in both languages, while an exact sender keeps the name", () => {
    const mail = [
      msg({ id: "in", from: "Cedar", fromAddress: route, date: at(4), subject: "incoming note" }),
      {
        ...msg({
          id: "out",
          from: "Me",
          fromAddress: "me@ex.test",
          date: at(3),
          subject: "Re: incoming note",
        }),
        to: [{ name: "Cedar", address: route }],
      },
    ];
    draw(<Address messages={mail} />);
    expect(screen.getByRole("button", { name: "Cedar: incoming note" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "To Cedar: Re: incoming note" })).toBeTruthy();
    cleanup();
    draw(<Address messages={mail} />, "de");
    expect(screen.getByRole("button", { name: "An Cedar: Re: incoming note" })).toBeTruthy();
  });
});
