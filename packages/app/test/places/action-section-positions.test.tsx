/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { ActionList } from "../../src/action/ActionList.js";

const world = vi.hoisted(() => {
  const message = (id: string, unread: boolean) => ({
    id,
    from: { name: id, address: `${id}@example.test` },
    subject: `about ${id}`,
    date: null,
    unread,
    ids: [id],
    hasAttachments: false,
  });
  const a = message("a", true);
  const b = message("b", true);
  const c = message("c", false);
  return {
    model: {
      fresh: [a, b],
      earlier: [c],
      unread: 3,
      empty: false,
      stamp: () => "",
      done: () => undefined,
      notAction: () => undefined,
      doneOffered: () => false,
      origin: () => undefined,
      list: { rows: [a, b, c], cursor: null, press: () => undefined, verbs: undefined },
    },
  };
});

vi.mock("@ohmail/app-logic/action", () => ({ useActionModel: () => world.model }));
vi.mock("../../src/frame/ProductSwitch.js", () => ({ ProductSwitch: () => null }));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: ReactNode }) => <>{children}</>,
  ListHead: () => null,
  ListActions: () => null,
  useListPull: () => ({}),
}));
vi.mock("../../src/place-list/MailRowMenu.js", async () => {
  const { Row } = await import("@ohmail/ui/mail");
  return { MailRow: Row };
});
vi.mock("../../src/place-list/QuickFind.js", () => ({ useListFind: () => ({}) }));
vi.mock("../../src/place-list/mark-all-read.js", () => ({
  unreadIdsOf: () => [],
  useMarkAllRead: () => false,
}));
vi.mock("../../src/place-list/people.js", () => ({ useRowPeople: () => () => ({ people: [] }) }));
vi.mock("../../src/place-list/use-moving-rows.js", () => ({ useMovingRows: () => undefined }));
vi.mock("../../src/place-list/use-row-contact.js", () => ({
  useRowContact: () => ({ screen: () => undefined, card: null }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("../../src/touch/index.js", () => ({ useRowSwipe: () => undefined }));

const plan = { device: "desktop", rail: "side" } as unknown as ComponentProps<typeof ActionList>["plan"];

afterEach(cleanup);

function itemsOf(group: string) {
  return Array.from(screen.getByRole("list", { name: group }).querySelectorAll('[role="listitem"]'));
}

it("Each New row says its place within New alone", () => {
  render(<ActionList plan={plan} />);
  const items = itemsOf("group.new");
  expect(items.map((el) => el.getAttribute("aria-posinset"))).toEqual(["1", "2"]);
  expect(items.every((el) => el.getAttribute("aria-setsize") === "2")).toBe(true);
  expect(items[0].getAttribute("data-index")).toBe("0");
});

it("The one Earlier row says one of one and keeps its global place", () => {
  render(<ActionList plan={plan} />);
  const items = itemsOf("group.earlier");
  expect(items.map((el) => el.getAttribute("aria-posinset"))).toEqual(["1"]);
  expect(items.every((el) => el.getAttribute("aria-setsize") === "1")).toBe(true);
  expect(items[0].getAttribute("data-index")).toBe("2");
});
