/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { forgetActionSwitches } from "@ohmail/app-logic/action";
import { message, mountMailFrame, unmountAll } from "./_registered-mail-frame.js";

const lifted = message("action-lift", {
  folder: "ohmail/News", unread: true, from: { name: "Synthetic sender", address: ["sender", "example.invalid"].join(String.fromCharCode(64)) },
  needsAction: { place: "ohmail/News", reason: "Update the card before the synthetic service pauses. ".repeat(4), deadline: "2026-12-19" },
});
const plain = message("action-control", { unread: true });
const settings = (on: boolean) => ({ on, screened: false, excluded: [], recent: [], aiEnabled: true });
const rail = () => within(screen.getByRole("navigation", { name: "Places" }));
afterEach(() => { unmountAll(); forgetActionSwitches(); localStorage.clear(); sessionStorage.clear(); });

it("remote Off hides Action after the lift update without a remount", async () => {
  let on = true;
  const { store, engine } = await mountMailFrame("#/ohbox", [plain, lifted], {
    wires: { screening: { readNeedsAction: async () => settings(on), changeNeedsAction: async () => settings(on) } } as never,
  });
  await rail().findByRole("button", { name: "Action 1" });
  await screen.findByRole("button", { name: "1 unread, Action" });
  on = false;
  const { needsAction, ...returned } = lifted;
  await act(async () => {
    await store.applyChanges([{ type: "message", op: "update", id: lifted.id, updatedAt: lifted.updatedAt, seq: 100, entity: returned },
      { type: "settings", op: "update", id: "acct-1", updatedAt: lifted.updatedAt, seq: 101, entity: { needsActionOn: false, needsActionExcluded: 0 } }]);
    await engine.syncOnce();
  });
  expect(engine.read().get< typeof lifted >("message", lifted.id)?.needsAction).toBeUndefined();
  expect(screen.queryByRole("button", { name: "1 unread, Action" })).toBeNull();
  expect(rail().queryByRole("button", { name: /^Action(?: |$)/ })).toBeNull();
});

it("Move to the origin settles the lift with one Undo and no physical move", async () => {
  const edits: unknown[] = [];
  const mutations: string[] = [];
  const settledAt = "2026-12-11T08:00:00.000Z";
  const { engine } = await mountMailFrame("#/action", [plain, lifted], {
    prepareEngine: (engine) => {
      const original = engine.mutate.bind(engine);
      engine.mutate = (...args) => {
        mutations.push(args[0].kind);
        return original(...args);
      };
    },
    wires: { screening: {
      readNeedsAction: async () => settings(true),
      changeNeedsAction: async (edit: unknown) => {
        edits.push(edit);
        return { ...settings(true), resolved: true, settledAt, returned: { ids: [lifted.id], places: [] } };
      },
    } } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  const row = document.querySelector(`.oh-row[data-id='${lifted.id}']`);
  expect(row).not.toBeNull();
  fireEvent.click(row!);
  await screen.findByText(/^Update the card/, { selector: ".rd-action-what" });
  fireEvent.keyDown(document.body, { key: "m" });
  const menu = document.querySelector('[role="menu"][aria-label="Move"]');
  expect(menu, "Move menu opened").not.toBeNull();
  fireEvent.click(within(menu as HTMLElement).getByText("News", { exact: true }));
  const undo = await screen.findByRole("button", { name: "Undo" });
  expect(edits).toEqual([{ kind: "resolve", messageId: lifted.id, outcome: "moved" }]);
  expect(engine.read().get<typeof lifted>("message", lifted.id)?.needsAction).toBeUndefined();
  await act(async () => { fireEvent.click(undo); });
  expect(edits).toEqual([
    { kind: "resolve", messageId: lifted.id, outcome: "moved" },
    { kind: "reopen", messageId: lifted.id, settledAt },
  ]);
  expect(engine.read().get<typeof lifted>("message", lifted.id)?.needsAction).toEqual(lifted.needsAction);
  expect(mutations).not.toContain("move");
});

it("remote Off leaves the mounted Action route even when there are no lifts to return", async () => {
  const { address, store, engine } = await mountMailFrame("#/action", [plain], {
    wires: { screening: { readNeedsAction: async () => settings(true), changeNeedsAction: async () => settings(true) } } as never,
  });
  await rail().findByRole("button", { name: "Action" });
  await act(async () => {
    await store.applyChanges([{
      type: "settings", op: "update", id: "acct-1", updatedAt: plain.updatedAt, seq: 101,
      entity: { needsActionOn: false, needsActionExcluded: 0 },
    }]);
    await engine.syncOnce();
  });
  expect(address.read()).toMatch(/ohbox/);
  expect(rail().queryByRole("button", { name: "Action" })).toBeNull();
});

it("off at a bookmarked Action route hides the rail item", async () => {
  const { address } = await mountMailFrame("#/action", [plain], {
    wires: { screening: { readNeedsAction: async () => settings(false), changeNeedsAction: async () => settings(false) } } as never,
  });
  expect(address.read()).toMatch(/ohbox/);
  expect(rail().queryByRole("button", { name: "Action" })).toBeNull();
});

it("the first Not action shortcut opens the first row and only the next changes it", async () => {
  const edits: string[] = [];
  await mountMailFrame("#/action", [plain, lifted], {
    wires: { screening: {
      readNeedsAction: async () => settings(true),
      changeNeedsAction: async (edit: { kind: string; outcome?: string }) => {
        edits.push(edit.outcome ?? edit.kind);
        return { ...settings(true), resolved: true, settledAt: lifted.updatedAt };
      },
    } } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  expect(document.querySelector(".rd-action-what")).toBeNull();
  fireEvent.keyDown(document.body, { key: "n" });
  await screen.findByText(/^Update the card/, { selector: ".rd-action-what" });
  expect(edits).toEqual([]);
  fireEvent.keyDown(document.body, { key: "n" });
  expect(edits).toEqual(["not_action"]);
  await act(async () => {});
});

it("Action letter shortcuts run their own verbs and g o stays navigation", async () => {
  const edits: string[] = [];
  const { address } = await mountMailFrame("#/action", [plain, lifted, { ...lifted, id: "another" }], {
    wires: { screening: {
      readNeedsAction: async () => settings(true),
      changeNeedsAction: async (edit: { kind: string; outcome?: string }) => {
        edits.push(edit.outcome ?? edit.kind);
        return { ...settings(true), resolved: true, settledAt: "2026-12-11T08:00:00.000Z" };
      },
    } } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  fireEvent.click(document.querySelector(".oh-row[data-id='action-lift']")!);
  await screen.findByText(/^Update the card/, { selector: ".rd-action-what" });
  fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
  expect(edits).toEqual(["done"]);
  expect(address.read()).toContain("another");
  fireEvent.keyDown(document.body, { key: "n" });
  expect(edits).toEqual(["done", "not_action"]);
  fireEvent.keyDown(document.body, { key: "g" });
  fireEvent.keyDown(document.body, { key: "o" });
  expect(address.read()).toMatch(/ohbox/);
  await act(async () => {});
});

it("o from an open Action letter files through the normal Ohbox move", async () => {
  const seenKinds: string[] = [];
  await mountMailFrame("#/action", [plain, lifted], {
    prepareEngine: (engine) => {
      const original = engine.mutate.bind(engine);
      engine.mutate = (...args) => {
        seenKinds.push(args[0].kind);
        return original(...args);
      };
    },
    wires: { screening: { readNeedsAction: async () => settings(true), changeNeedsAction: async () => settings(true) } } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  fireEvent.click(document.querySelector(".oh-row[data-id='action-lift']")!);
  await screen.findByText(/^Update the card/, { selector: ".rd-action-what" });
  await act(async () => { fireEvent.keyDown(document.body, { key: "o" }); });
  expect(seenKinds.some((kind) => kind.includes("move"))).toBe(true);
});
