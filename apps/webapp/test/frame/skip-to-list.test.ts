/** @vitest-environment jsdom */
import { userEvent } from "../../../../packages/testing/src/keyboard.js";
import { afterEach, expect, it } from "vitest";
import { message, mountMailFrame, unmountAll } from "../_registered-mail-frame.js";

afterEach(unmountAll);

it.each(["#/ohbox", "#/ohbox/m/letter"])("offers the list before the rail on %s", async (route) => {
  const user = userEvent.setup();
  const { el } = await mountMailFrame(route, [message("letter")]);
  expect(document.activeElement === document.body).toBe(true);
  await user.tab();
  expect(document.activeElement?.textContent).toBe("Skip to the list.");
  await user.keyboard("{Enter}");
  expect(document.activeElement?.matches("main .fr-list")).toBe(true);
  await user.tab();
  expect(el.querySelector(".fr-list")?.contains(document.activeElement)).toBe(true);
});
