/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { ActionList } from "../../src/action/ActionList.js";

/** Three fresh letters, same subject and address: two with no name to show, one with a name. */
const world = vi.hoisted(() => {
  const message = (id: string, name: string | null) => ({
    id,
    from: { name, address: "post@xn--bcher-kva.example" },
    subject: "Oak",
    date: "2026-11-10T10:35:00Z",
    sortAt: "2026-11-10T10:35:00Z",
    unread: true,
    ids: [id],
    hasAttachments: false,
  });
  const blank = message("blank", "");
  const none = message("none", null);
  const named = message("named", "Mira");
  return {
    model: {
      fresh: [blank, none, named],
      earlier: [],
      unread: 3,
      empty: false,
      answers: null,
      stamp: (iso: string) => iso,
      done: () => undefined,
      notAction: () => undefined,
      doneOffered: () => false,
      origin: () => undefined,
      list: { rows: [blank, none, named], cursor: null, press: () => undefined, verbs: undefined },
    },
  };
});

vi.mock("@ohmail/app-logic/action", () => ({ useActionModel: () => world.model }));
vi.mock("../../src/frame/ProductSwitch.js", () => ({ ProductSwitch: () => null }));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ children }: { children?: import("react").ReactNode }) => <>{children}</>,
  ListHead: () => null,
  ListActions: () => null,
  useListPull: () => ({}),
}));
vi.mock("../../src/place-list/MailRowMenu.js", () => ({
  MailRow: ({ listing, address }: { listing: { name: string }; address: string }) => (
    <output data-address={address}>{listing.name}</output>
  ),
}));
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

it("An empty and a missing name both fall back to the readable address", () => {
  render(<ActionList plan={plan} />);
  const names = Array.from(document.querySelectorAll("output"), (el) => el.textContent);
  expect(names.slice(0, 2)).toEqual(["post@bücher.example: Oak", "post@bücher.example: Oak"]);
});

it("A name that says something stays, and every row keeps the raw address", () => {
  render(<ActionList plan={plan} />);
  const rows = Array.from(document.querySelectorAll("output"));
  expect(rows.map((el) => el.textContent)).toEqual([
    "post@bücher.example: Oak",
    "post@bücher.example: Oak",
    "Mira: Oak",
  ]);
  expect(rows.map((el) => el.getAttribute("data-address"))).toEqual([
    "post@xn--bcher-kva.example",
    "post@xn--bcher-kva.example",
    "post@xn--bcher-kva.example",
  ]);
});
