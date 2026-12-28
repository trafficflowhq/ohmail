/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { afterEach, expect, it } from "vitest";
import { modelOf, mountPlace, sender } from "./screener-world.js";

afterEach(cleanup);

function openByPrefix(container: HTMLElement, prefix: string) {
  const open = [...container.querySelectorAll<HTMLElement>(".oh-row-open")].find((b) =>
    b.getAttribute("aria-label")?.startsWith(prefix),
  );
  if (!open) throw new Error(`no row opens by ${prefix}`);
  return open;
}

it("shows the bookshop domain the card prints in the sender row", () => {
  const shop = sender("shop", "Shop", {
    from: { name: null, address: "team@xn--bcher-kva.test" },
  }) as ScreenerSenderDTO;
  const orders = sender("orders", "Orders", {
    from: { name: "Orders", address: "orders@xn--bcher-kva.test" },
  }) as ScreenerSenderDTO;
  const { view } = mountPlace(modelOf({ flushes: 0 }, { waiting: [shop, orders], waitingCount: 2 }));
  const unnamed = openByPrefix(view.container, "team@");
  expect(unnamed.getAttribute("aria-label")).toBe("team@bücher.test: A letter from Shop");
  const named = openByPrefix(view.container, "Orders:");
  expect(named.getAttribute("aria-label")).toBe("Orders: A letter from Orders");
  expect(named.closest(".oh-row")?.querySelector(".oh-row-address")?.textContent).toBe("orders@bücher.test");
});
