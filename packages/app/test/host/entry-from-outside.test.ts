/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { fragmentAddress } from "../../src/host/browser/address.js";

/** An entry made from outside carries none of the page router's words; a replace gives them back to it. */
afterEach(() => vi.restoreAllMocks());

it("a replace on an entry from outside keeps the router from putting the old address back", () => {
  history.replaceState({ __NA: true, tree: "mailbox" }, "", "/mailbox#/ohbox");
  const address = fragmentAddress(window);
  address.subscribe(() => {});
  history.pushState(null, "", "#/search");
  /* The router as it stands: a write without its word is an address of its own, which it writes again later. */
  let owed: string | null = null;
  const write = history.replaceState.bind(history);
  vi.spyOn(history, "replaceState").mockImplementation((state, unused, url) => {
    if (!(state as { __NA?: boolean } | null)?.__NA && url != null) owed = String(url);
    write(state, unused, url);
  });
  address.write("#/search?q=garden", "replace");
  address.write("#/search/m/letter?q=garden", "push");
  expect(owed).toBeNull();
  if (owed !== null) write(null, "", owed);
  expect(address.read()).toBe("#/search/m/letter?q=garden");
});
