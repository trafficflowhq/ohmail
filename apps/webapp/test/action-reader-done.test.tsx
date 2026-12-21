/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { forgetActionSwitches } from "@ohmail/app-logic/action";
import { message, mountMailFrame, unmountAll } from "./_registered-mail-frame.js";

afterEach(() => {
  unmountAll();
  forgetActionSwitches();
  localStorage.clear();
  sessionStorage.clear();
});

it("stops offering Done on the open letter after its read confirmation arrives", async () => {
  const letter = message("payment", {
    folder: "ohmail/News",
    unread: true,
    needsAction: { place: "ohmail/News", reason: "Update the card", deadline: null },
  });
  const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
  const edits: string[] = [];
  const { store, engine } = await mountMailFrame("#/action", [letter], {
    wires: {
      screening: {
        readNeedsAction: async () => settings,
        changeNeedsAction: async (edit: { outcome: string }) => {
          edits.push(edit.outcome);
          return { ...settings, resolved: true, settledAt: new Date().toISOString() };
        },
      },
    } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  fireEvent.click(document.querySelector(".oh-row[data-id='payment']")!);
  await screen.findByText(/^Update the card/, { selector: ".rd-action-what" });
  const done = () => fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
  await act(async () => {
    done();
  });
  expect(edits).toEqual(["done"]);
  const syncUnread = (unread: boolean, seq: number) =>
    act(async () => {
      await store.applyChanges([
        {
          type: "message",
          op: "update",
          id: letter.id,
          updatedAt: letter.updatedAt,
          seq,
          entity: { ...letter, unread },
        },
      ]);
      await engine.syncOnce();
    });
  await syncUnread(false, 100);
  expect(engine.read().get<typeof letter>("message", letter.id)?.unread).toBe(false);
  done();
  expect(edits).toEqual(["done"]);
  expect(screen.queryAllByRole("button", { name: "Done" })).toHaveLength(0);
  await syncUnread(true, 101);
  await act(async () => {
    done();
  });
  expect(edits).toEqual(["done", "done"]);
});

it("ignores repeated presses while saving and restores Done after refusal and Undo", async () => {
  const letter = message("invoice", {
    folder: "ohmail/News",
    unread: true,
    needsAction: { place: "ohmail/News", reason: "Pay the invoice", deadline: null },
  });
  const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
  const edits: string[] = [];
  let refuse!: () => void;
  const pending = new Promise<void>((resolve) => {
    refuse = resolve;
  });
  await mountMailFrame("#/action", [letter], {
    wires: {
      screening: {
        readNeedsAction: async () => settings,
        changeNeedsAction: async (edit: { kind: string; outcome?: string }) => {
          edits.push(edit.outcome ?? edit.kind);
          if (edits.length === 1) {
            await pending;
            return { ...settings, resolved: false };
          }
          return {
            ...settings,
            resolved: true,
            settledAt: new Date().toISOString(),
            returned: { ids: [letter.id], places: [] },
          };
        },
      },
    } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  fireEvent.click(document.querySelector(".oh-row[data-id='invoice']")!);
  await screen.findByText(/^Pay the invoice/, { selector: ".rd-action-what" });
  const done = () => fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
  done();
  done();
  expect(edits).toEqual(["done"]);
  await act(async () => {
    refuse();
  });
  await act(async () => {
    done();
  });
  done();
  expect(edits).toEqual(["done", "done"]);
  const undo = await screen.findByRole("button", { name: "Undo" });
  await act(async () => {
    fireEvent.click(undo);
  });
  fireEvent.click(document.querySelector(".oh-row[data-id=invoice]")!);
  await act(async () => {
    done();
  });
  expect(edits).toEqual(["done", "done", "reopen", "done"]);
});

for (const phone of [false, true]) {
  const device = phone ? "phone" : "web";
  it.each(["newer unread", "pending navigation"])(
    "keeps Done in sync on " + device + " after %s",
    async (scenario) => {
      const letter = message("invoice", {
        folder: "ohmail/News",
        unread: true,
        needsAction: { place: "ohmail/News", reason: "Pay the invoice", deadline: null },
      });
      const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
      const edits: string[] = [];
      const stamp = Date.now();
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { address, engine, store } = await mountMailFrame("#/action", [letter], {
        phone,
        wires: {
          screening: {
            readNeedsAction: async () => settings,
            changeNeedsAction: async (edit: { outcome: string }) => {
              edits.push(edit.outcome);
              if (scenario === "pending navigation" && edits.length === 1) {
                await pending;
                return { ...settings, resolved: false };
              }
              return { ...settings, resolved: true, settledAt: new Date(stamp).toISOString() };
            },
          },
        } as never,
      });
      const open = async () => {
        await screen.findByRole("heading", { name: "Action" });
        fireEvent.click(document.querySelector(".oh-row[data-id='invoice']")!);
        await screen.findByText(/^Pay the invoice/, { selector: ".rd-action-what" });
      };
      const done = () =>
        act(async () => {
          fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
        });
      await open();
      await done();
      if (scenario === "pending navigation") {
        await act(async () => {
          address.visit("#/ohbox");
        });
        expect(document.querySelector(".rd-action-what")).toBeNull();
        await act(async () => {
          address.visit("#/action");
        });
        expect(document.querySelector(".oh-row[data-id=invoice]")).toBeNull();
        await done();
        expect(edits).toEqual(["done"]);
        await act(async () => {
          finish();
        });
      } else {
        const sync = (seq: number, updatedAt: string) =>
          act(async () => {
            await store.applyChanges([
              {
                type: "message",
                op: "update",
                id: letter.id,
                seq,
                updatedAt,
                entity: { ...letter, updatedAt },
              },
            ]);
            await engine.syncOnce();
          });
        await sync(100, new Date(stamp - 100).toISOString());
        await done();
        expect(edits).toEqual(["done"]);
        await sync(101, new Date(stamp + 100).toISOString());
      }
      await open();
      await done();
      expect(edits).toEqual(["done", "done"]);
    },
  );
}

it.each(["button", "keyboard", "menu", "swipe"])("Done by %s leaves before the reply", async (input) => {
  const letters = Array.from({ length: 24 }, (_, i) =>
    message("request-" + i, {
      folder: "ohmail/News",
      unread: true,
      needsAction: { place: "ohmail/News", reason: "Confirm the parcel " + i, deadline: "2026-12-24" },
    }),
  );
  const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
  const edits: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const refused = input === "swipe" || input === "menu";
  const { address } = await mountMailFrame("#/action", letters, {
    service: input === "keyboard" ? "ownComputer" : "managed",
    phone: input === "swipe",
    wires: {
      screening: {
        readNeedsAction: async () => settings,
        changeNeedsAction: async (edit: { messageId: string; outcome?: string; kind: string }) => {
          edits.push(edit.outcome ?? edit.kind);
          await pending;
          return {
            ...settings,
            resolved: !refused,
            settledAt: new Date().toISOString(),
            returned: { ids: [edit.messageId], places: [] },
          };
        },
      },
    } as never,
  });
  await screen.findByRole("heading", { name: "Action" });
  const [row, next] = Array.from(document.querySelectorAll<HTMLElement>(".oh-row[data-id]"));
  const current = () => document.querySelector(`.oh-row[data-id='${row.dataset.id}']`);
  const pointer = (type: string, clientX: number) =>
    fireEvent(
      row,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerType: "touch", pointerId: 1 }),
    );
  let press: () => void;
  if (input === "keyboard") {
    fireEvent.click(row);
    await screen.findByText(/^Confirm the parcel/, { selector: ".rd-action-what" });
    press = () => fireEvent.keyDown(document.body, { key: "I", shiftKey: true });
  } else if (input === "swipe") {
    pointer("pointerdown", 300);
    pointer("pointermove", 100);
    press = () => pointer("pointerup", 100);
  } else {
    if (input === "menu") fireEvent.contextMenu(row);
    const scope = input === "menu" ? document.querySelector('[role="menu"]')! : row.parentElement!;
    const button = Array.from(scope.querySelectorAll("button,[role=menuitem]")).find(
      (b) => b.getAttribute("aria-label") === "Done" || b.textContent === "Done",
    );
    expect(!!button).toBe(true);
    press = () => fireEvent.click(button!);
  }
  press();
  // Read at once after the press while the reply is still held: the row has already left.
  const gone = !current();
  expect(edits).toEqual(["done"]);
  expect(gone).toBe(true);
  if (input === "keyboard") expect(address.read()).toContain(next.dataset.id);
  if (input === "button") expect(screen.queryByRole("button", { name: "Action 23" })).toBeTruthy();
  if (input === "keyboard") fireEvent.keyDown(document.body, { key: "z" });
  await act(async () => finish());
  if (refused) {
    const notes = Array.from(document.querySelectorAll(".fr-report")).filter((n) =>
      (n.textContent ?? "").includes("Nothing changed. Try it again"),
    );
    expect(notes).toHaveLength(1);
  } else {
    if (input !== "keyboard") {
      const undo = await screen.findByRole("button", { name: "Undo" });
      await act(async () => {
        fireEvent.click(undo);
      });
    }
    expect(edits).toEqual(["done", "reopen"]);
  }
  expect(!!current()).toBe(true);
  // The phone frame shows no count button; the other frames count the letter back.
  if (input !== "keyboard" && input !== "swipe")
    expect(screen.queryByRole("button", { name: "Action 24" })).toBeTruthy();
});
