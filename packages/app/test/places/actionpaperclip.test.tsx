/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { ActionList } from "../../src/action/ActionList.js";

/** Two fresh letters, reason Check with no deadline: one with a file, one without. */
const world = vi.hoisted(() => {
  const message = (id: string, hasAttachments: boolean) => ({
    id,
    from: { name: null, address: "post@example" },
    subject: "Oak",
    date: "2026-11-10T10:35:00Z",
    sortAt: "2026-11-10T10:35:00Z",
    unread: true,
    ids: [id],
    hasAttachments,
    needsAction: { reason: "Check", deadline: null },
  });
  const withFile = message("with-file", true);
  const plain = message("plain", false);
  return {
    locale: "en",
    model: {
      fresh: [withFile, plain],
      earlier: [],
      unread: 2,
      empty: false,
      answers: null,
      stamp: (iso: string) => iso,
      done: () => undefined,
      notAction: () => undefined,
      doneOffered: () => false,
      origin: () => undefined,
      list: { rows: [withFile, plain], cursor: null, press: () => undefined, verbs: undefined },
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
  MailRow: ({ listing, file }: { listing: { spoken: string }; file?: string }) => (
    <output data-spoken={listing.spoken} data-file={file} />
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
vi.mock("../../src/text/index.js", async () => {
  const { default: en } = await import("../../messages/action.en.json");
  const { default: de } = await import("../../messages/action.de.json");
  return {
    useText: () => (key: string) => {
      if (!key.startsWith("row.")) return key;
      const rows = (world.locale === "de" ? de : en).action.row as Record<string, string>;
      return rows[key.slice("row.".length)];
    },
    useLocale: () => world.locale,
  };
});
vi.mock("../../src/touch/index.js", () => ({ useRowSwipe: () => undefined }));

const plan = { device: "desktop", rail: "side" } as unknown as ComponentProps<typeof ActionList>["plan"];

afterEach(cleanup);

it("An action letter with a file says so after its reason and read state, in English", () => {
  world.locale = "en";
  render(<ActionList plan={plan} />);
  const rows = Array.from(document.querySelectorAll("output"));
  expect(rows[0].getAttribute("data-spoken")).toBe("Check, Unread, Has an attachment");
  expect(rows[0].getAttribute("data-file")).toBe("Has an attachment");
  expect(rows[1].getAttribute("data-spoken")).toBe("Check, Unread");
  expect(rows[1].getAttribute("data-file")).toBe(null);
});

it("In German the same row ends with its file phrase", () => {
  world.locale = "de";
  render(<ActionList plan={plan} />);
  const rows = Array.from(document.querySelectorAll("output"));
  expect(rows[0].getAttribute("data-spoken")).toBe("Check, Ungelesen, Hat einen Anhang");
  expect(rows[0].getAttribute("data-file")).toBe("Hat einen Anhang");
  expect(rows[1].getAttribute("data-spoken")).toBe("Check, Ungelesen");
  expect(rows[1].getAttribute("data-file")).toBe(null);
});
