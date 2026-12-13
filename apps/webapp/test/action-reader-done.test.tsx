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
        await open();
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
      await done();
      expect(edits).toEqual(["done", "done"]);
    },
  );
}
