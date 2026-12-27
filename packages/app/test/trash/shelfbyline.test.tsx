/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { TrashRowWire } from "@ohmail/client-engine";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import trashEn from "../../messages/trash.en.json" with { type: "json" };
import { LIST_WORDS, listFrame } from "../places/list-seat.js";
import { at, msg } from "../places/lists-world.js";

afterEach(cleanup);

function row(id: string, from: { name: string; address: string }): TrashRowWire {
  return {
    ...msg({ id, subject: `About ${id}` }),
    trashedAt: at(3),
    restoreTo: "INBOX",
    from,
  } as TrashRowWire;
}

it("names the sender when a deleted row has a blank display name", async () => {
  const { host } = listFrame({
    first: "#/trash",
    letters: [],
    engine: () => ({
      trashAvailable: () => true,
      listTrash: async () => ({
        state: "ready" as const,
        items: [
          row("a", { name: "", address: "a@example.test" }),
          row("b", { name: "  ", address: "b@example.test" }),
          row("c", { name: "Tim Keller", address: "c@example.test" }),
        ],
        nextCursor: null,
      }),
    }),
  });
  render(
    <TextProvider locale="en" messages={{ ...LIST_WORDS, ...trashEn }} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  await screen.findByRole("button", { name: "a@example.test: About a" });
  expect(screen.getByRole("button", { name: "b@example.test: About b" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tim Keller: About c" })).toBeTruthy();
});
