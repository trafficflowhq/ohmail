/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { ActionList } from "../../src/action/ActionList.js";

const world = vi.hoisted(() => ({
  state: {
    fresh: [] as unknown[],
    earlier: [] as unknown[],
    unread: 0,
    empty: false,
    stamp: () => "",
    done: () => undefined,
    notAction: () => undefined,
    doneOffered: () => false,
    origin: () => undefined,
    list: { rows: [] as unknown[], cursor: null, press: () => undefined, verbs: undefined },
  },
  filtering: false,
}));

vi.mock("@ohmail/app-logic/action", () => ({ useActionModel: () => world.state }));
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
vi.mock("../../src/place-list/QuickFind.js", () => ({
  useListFind: () => ({ filtering: world.filtering, field: null, tail: null }),
}));
vi.mock("../../src/place-list/mark-all-read.js", () => ({
  unreadIdsOf: () => [],
  useMarkAllRead: () => false,
}));
vi.mock("../../src/place-list/people.js", () => ({ useRowPeople: () => () => ({ people: [] }) }));
vi.mock("../../src/place-list/use-moving-rows.js", () => ({ useMovingRows: () => undefined }));
vi.mock("../../src/place-list/use-row-contact.js", () => ({
  useRowContact: () => ({ screen: () => undefined, card: null }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => (key === "empty" ? "Nothing to do" : key),
  useLocale: () => "en",
}));
vi.mock("../../src/touch/index.js", () => ({ useRowSwipe: () => undefined }));

const plan = { device: "desktop", rail: "side" } as unknown as ComponentProps<typeof ActionList>["plan"];

afterEach(() => {
  world.state.empty = false;
  world.filtering = false;
  cleanup();
});

it("Settling into empty gives one status that says the words", () => {
  const view = render(<ActionList plan={plan} />);
  expect(screen.queryAllByRole("status")).toHaveLength(0);

  world.state.empty = true;
  view.rerender(<ActionList plan={plan} />);
  const statuses = screen.getAllByRole("status");
  expect(statuses).toHaveLength(1);
  expect(statuses[0].textContent).toContain("Nothing to do");
  expect(document.querySelectorAll(".oh-empty-label")).toHaveLength(1);
});

it("Filtering hides the settled words", () => {
  world.state.empty = true;
  const view = render(<ActionList plan={plan} />);
  expect(screen.getAllByRole("status")).toHaveLength(1);

  world.filtering = true;
  view.rerender(<ActionList plan={plan} />);
  expect(screen.queryAllByRole("status")).toHaveLength(0);
  expect(document.querySelectorAll(".oh-empty-label")).toHaveLength(0);
});
