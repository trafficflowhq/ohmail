/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { computeZone } from "../src/keys/zone-nav.js";

afterEach(() => {
  document.body.replaceChildren();
});

it("a dialog inside the reader owns its keys while the open drawer beside it takes the rail", () => {
  document.body.innerHTML = `
    <div class="reader"><div role="dialog"><button type="button">hold</button></div></div>
    <nav class="rail open"><button type="button">piles</button></nav>
  `;
  const dialogButton = document.querySelector<HTMLButtonElement>(".reader button")!;
  const drawerButton = document.querySelector<HTMLButtonElement>(".rail button")!;
  dialogButton.focus();
  expect(computeZone()).toBe("none");
  drawerButton.focus();
  expect(computeZone()).toBe("rail");
});

it("a menu inside the reader suspends the keys, plain buttons in the reader and beside it keep it", () => {
  document.body.innerHTML = `
    <section role="dialog">
      <div class="reader">
        <div role="menu"><button type="button">tag</button></div>
        <button type="button">inside reader</button>
      </div>
      <button type="button">beside reader</button>
    </section>
  `;
  const menuButton = document.querySelector<HTMLButtonElement>('[role="menu"] button')!;
  const insideButton = document.querySelectorAll<HTMLButtonElement>(".reader > button")[0]!;
  const besideButton = document.querySelector<HTMLButtonElement>("section > button:last-child")!;
  menuButton.focus();
  expect(computeZone()).toBe("none");
  insideButton.focus();
  expect(computeZone()).toBe("reader");
  besideButton.focus();
  expect(computeZone()).toBe("reader");
});
