import { expect, it, vi } from "vitest";
import type { FrameSupplies } from "@ohmail/app/host";
import { openMailNotice } from "../app/(product)/mailbox/web-notice-open";

it("opens a letter whose id holds a dot or a colon", () => {
  const write = vi.fn();
  const address = { write } as unknown as FrameSupplies["address"];
  const present = (id: string) => id === "box:42" || id === "mail.17";
  expect(openMailNotice(address, "box:42", present)).toBe(true);
  expect(openMailNotice(address, "mail.17", present)).toBe(true);
  expect(write.mock.calls).toEqual([
    ["#/ohbox/m/box:42", "push"],
    ["#/ohbox/m/mail.17", "push"],
  ]);
});

it("falls back to the Ohbox for an id that is not an id, without asking", () => {
  const write = vi.fn();
  const address = { write } as unknown as FrameSupplies["address"];
  const ask = vi.fn(() => true);
  expect(openMailNotice(address, "box/42", ask)).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledWith("#/ohbox", "push");
});