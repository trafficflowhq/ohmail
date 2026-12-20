/** @vitest-environment jsdom */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetActionSwitches } from "@ohmail/app-logic/action";
import { message, mountMailFrame, unmountAll } from "./_registered-mail-frame.js";

afterEach(() => {
  unmountAll();
  forgetActionSwitches();
  localStorage.clear();
  sessionStorage.clear();
});

const more = () => within(screen.getByRole("toolbar")).getByRole("button", { name: "More" });

async function mark(label: string, shortcut?: string | null) {
  fireEvent.click(more());
  const menu = await screen.findByRole("menu", { name: "More" });
  const items = within(menu).queryAllByRole("menuitem", { name: label });
  expect(items).toHaveLength(1);
  if (shortcut !== undefined) expect(items[0]!.getAttribute("aria-keyshortcuts")).toBe(shortcut);
  await act(async () => {
    fireEvent.click(items[0]!);
  });
}

async function openAction(phone: boolean) {
  const letter = message("ticket", {
    folder: "ohmail/News",
    needsAction: { place: "ohmail/News", reason: "Collect the tickets", deadline: null },
  });
  const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
  const changeNeedsAction = vi.fn(async () => settings);
  const { engine, store, address } = await mountMailFrame("#/action", [letter], {
    phone,
    wires: { screening: { readNeedsAction: async () => settings, changeNeedsAction } } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  const row = () => document.querySelector(".oh-row[data-id='ticket']")!;
  fireEvent.click(row());
  await screen.findByText(/^Collect the tickets/, { selector: ".rd-action-what" });
  await act(async () => {
    await store.applyChanges([
      {
        type: "message",
        op: "update",
        id: letter.id,
        seq: 100,
        updatedAt: letter.updatedAt,
        entity: { ...letter, unread: false },
      },
    ]);
    await engine.syncOnce();
  });
  const unread = () => engine.read().get<typeof letter>("message", letter.id)?.unread;
  expect(unread()).toBe(false);
  return { address, row, unread, changeNeedsAction, mutate: vi.spyOn(engine, "mutate") };
}

it.each([false, true])("keeps an Action letter unread after leaving the reader, phone %s", async (phone) => {
  const { address, row, unread, changeNeedsAction, mutate } = await openAction(phone);
  await mark("Mark unread");
  expect(unread()).toBe(true);
  if (!phone) expect(row().hasAttribute("data-unread")).toBe(true);
  await act(async () => {
    address.visit("#/action");
  });
  expect(row().hasAttribute("data-unread")).toBe(true);
  expect(unread()).toBe(true);
  expect(mutate.mock.calls.map(([edit]) => edit)).toMatchObject([
    { kind: "mark_seen", messageIds: ["ticket"], unread: true },
  ]);
  expect(changeNeedsAction).not.toHaveBeenCalled();
});

it.each([true, false])("keeps Shift+I for Done in the reader, unread %s", async (unread) => {
  const { changeNeedsAction, mutate } = await openAction(false);
  if (unread) await mark("Mark unread", "u");
  mutate.mockClear();
  await act(async () => {
    fireEvent.keyDown(more(), { key: "I", shiftKey: true });
  });
  expect(changeNeedsAction).toHaveBeenCalledWith({ kind: "resolve", messageId: "ticket", outcome: "done" });
  expect(mutate).not.toHaveBeenCalled();
});

it("uses u and More to change read state in Action without resolving the task", async () => {
  const { unread, changeNeedsAction } = await openAction(false);
  await act(async () => {
    fireEvent.keyDown(more(), { key: "u" });
  });
  expect(unread()).toBe(true);
  await mark("Mark read", null);
  expect(unread()).toBe(false);
  expect(changeNeedsAction).not.toHaveBeenCalled();
});

it("keeps Mark read out of More when it already stands on the bar", async () => {
  const letter = message("workshop");
  const { engine } = await mountMailFrame("#/ohbox/m/workshop", [letter]);
  const button = await screen.findByRole("button", { name: "Mark read" });
  fireEvent.click(more());
  const menu = await screen.findByRole("menu", { name: "More" });
  expect(within(menu).queryByRole("menuitem", { name: "Mark read" })).toBeNull();
  fireEvent.keyDown(menu, { key: "Escape" });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(engine.read().get<typeof letter>("message", letter.id)?.unread).toBe(false);
});

it("marks a held letter without screening the sender", async () => {
  const letter = message("invitation", { folder: "ohmail/Screener" });
  const { engine } = await mountMailFrame("#/screener", [letter]);
  fireEvent.click(await screen.findByRole("button", { name: /Subject invitation/ }));
  await mark("Mark read", "Shift+I");
  expect(engine.read().get<typeof letter>("message", letter.id)).toMatchObject({
    unread: false,
    folder: letter.folder,
  });
  await act(async () => {
    fireEvent.keyDown(document.body, { key: "u" });
  });
  expect(engine.read().get<typeof letter>("message", letter.id)?.unread).toBe(true);
});
