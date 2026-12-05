import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import type { WorldActions } from "../src/state/live";
import { Copy } from "../src/copy";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";
import frameEn from "../../../packages/app/messages/frame.en.json";
import frameDe from "../../../packages/app/messages/frame.de.json";
import { ItemChangeNotice } from "../src/ui/ItemChangeNotice";
import { changesForLetter, changesForDraft } from "../src/ui/item-change";

vi.mock("react-native", () => ({ View: "View" }));
vi.mock("../src/ui/base", () => ({ Txt: "Txt", Button: "Button" }));
const row = {
  id: "refusal",
  key: "intent",
  mutation: { kind: "move" as const, messageId: "letter", folder: "INBOX" },
  at: 1,
  attempts: 1,
  error: { message: "", code: null, status: 422 },
  superseded: false,
  retryable: false,
  refusedCode: "refused",
};
let tree: ReactTestRenderer;
afterEach(async () => {
  if (tree) await act(() => tree.unmount());
});

it("shows both answers at the refused letter and sends one retry across two presses", async () => {
  const retryAbandoned = vi.fn().mockResolvedValue({ status: "confirmed" });
  const changes = changesForLetter([row], ["sibling", "letter"]);
  expect(changesForLetter([row], ["elsewhere"])).toEqual([]);
  expect(changesForLetter([{ ...row, retryable: true }], ["letter"])).toEqual([]);
  await act(() => {
    tree = create(
      <ItemChangeNotice change={changes[0]!} actions={{ retryAbandoned } as unknown as WorldActions} />,
    );
  });
  const buttons = tree.root.findAll((n) => String(n.type) === "Button");
  expect(buttons.map((b) => b.props.label)).toEqual([Copy.unsavedRetry, Copy.unsavedDiscard]);
  await act(async () => {
    buttons[0]!.props.onPress();
    buttons[0]!.props.onPress();
  });
  expect(retryAbandoned.mock.calls).toEqual([["refusal"]]);
});

it("lists the queued discard at its draft and withdraws it by its original key", async () => {
  for (const [phone, web] of [[EN, frameEn.sync], [DE, frameDe.sync]] as const) {
    for (const name of ["unsavedRetry", "unsavedDiscard", "unsavedNoReason", "unsavedSuperseded"] as const)
      expect(phone[name]).toBe(web[name]);
  }
  expect(EN.draftsDiscardQueued).toContain("this phone could not reach your account");
  expect(DE.draftsDiscardQueued).toContain("Dieses Handy konnte deinen Account nicht erreichen");
  const queued = { id: "row", key: "intent", mutation: { kind: "draft_discard" as const, draftId: "draft" } };
  const discardQueued = vi.fn().mockResolvedValue("withdrawn");
  const retryQueued = vi.fn().mockResolvedValue(null); // The drain took the queued row just before this press.
  expect(changesForDraft([], [queued], "other")).toEqual([]);
  await act(() => {
    tree = create(
      <ItemChangeNotice
        change={changesForDraft([], [queued], "draft")[0]!}
        actions={{ discardQueued, retryQueued } as unknown as WorldActions}
      />,
    );
  });
  const buttons = tree.root.findAll((n) => String(n.type) === "Button");
  expect(buttons.map((b) => b.props.label)).toEqual([Copy.unsavedRetry, Copy.unsavedDiscard]);
  await act(async () => {
    buttons[0]!.props.onPress();
  });
  await act(async () => {
    buttons[1]!.props.onPress();
  });
  expect(retryQueued.mock.calls).toEqual([["row"]]);
  expect(discardQueued.mock.calls).toEqual([["intent"]]);
});

it("keeps a sender filing refusal at the held letter when the decision covered the entire sender", () => {
  const refusal = {
    ...row,
    mutation: { kind: "screener_decide" as const, senderId: "sender", decision: "yes" as const },
  };
  const letters = (id: string) => (id === "sender" ? ["held"] : []);
  expect(changesForLetter([refusal], ["held"], letters)).toHaveLength(1);
  expect(changesForLetter([refusal], ["other"], letters)).toEqual([]);
});
