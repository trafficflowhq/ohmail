/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { ActionList } from "../../src/action/ActionList.js";

/** Two fresh letters, one without a header date and one whose header lies ahead: both show the reading instant. */
const world = vi.hoisted(() => {
  const message = (id: string, date: string | null) => ({
    id,
    from: { name: id, address: `${id}@example.test` },
    subject: `about ${id}`,
    date,
    sortAt: "2026-11-10T10:35:00Z",
    unread: true,
    ids: [id],
    hasAttachments: false,
  });
  const a = message("a", null);
  const b = message("b", "2030-01-01T12:00:00Z");
  return {
    model: {
      fresh: [a, b],
      earlier: [],
      unread: 2,
      empty: false,
      stamp: (iso: string) => iso,
      done: () => undefined,
      notAction: () => undefined,
      doneOffered: () => false,
      origin: () => undefined,
      list: { rows: [a, b], cursor: null, press: () => undefined, verbs: undefined },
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

it("Each row shows the reading instant, for a missing date and a header ahead", () => {
  render(<ActionList plan={plan} />);
  const times = Array.from(document.querySelectorAll("time.oh-row-when"), (el) => el.textContent);
  expect(times).toEqual(["2026-11-10T10:35:00Z", "2026-11-10T10:35:00Z"]);
});
