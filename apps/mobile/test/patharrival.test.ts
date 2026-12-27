/**
 * A NATIVE PATH CHANGE JUST BEFORE THE LISTENER EXISTS IS STILL PICKED UP.
 *
 * The platform need not announce a path change twice: if the network changes while the door
 * registers its listener, a snapshot taken before the subscription would leave `networkNow` on
 * the old state — offline on an online phone. Like `watchFolds`, listen first, then read.
 */
import { afterEach, describe, expect, it } from "vitest";
import { installNetworkReader, networkNow, type NetworkState } from "../src/net/network-door";

afterEach(() => { installNetworkReader(null); });

describe("a path change landing while the listener is registered", () => {
  it.each([
    { from: "offline" as NetworkState, to: "online" as NetworkState },
    { from: "online" as NetworkState, to: "offline" as NetworkState },
  ])("the launch keeps the new state: a $from phone arriving as $to", ({ from, to }) => {
    let platformValue: unknown = from;
    let saved: ((reading: unknown) => void) | null = null;
    installNetworkReader({
      read: () => platformValue,
      subscribe: (l) => {
        /* The path changes as the subscription opens; no event is ever replayed. */
        platformValue = to;
        saved = l;
        return () => { saved = null; };
      },
    });
    expect(networkNow(), "the change at subscription time was lost").toBe(to);
    saved!(from);
    expect(networkNow()).toBe(from);
  });

  it("a reader whose subscribe throws still gives the snapshot", () => {
    installNetworkReader({ read: () => "online", subscribe: () => { throw new Error("no listener"); } });
    expect(networkNow()).toBe("online");
  });
});