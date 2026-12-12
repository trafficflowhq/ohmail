// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import messages from "../messages/en.json";
import {
  act, message, messageRow, mountShell, press as shellPress, stubDom, unmountAll,
} from "./_draft-shell.js";
import { mountWriting, rounds, unmountWritings } from "./_write-1-writing.js";

const askWords = messages.write.reply.ask;
const source = (rel: string): string => readFileSync(existsSync(rel) ? rel : "../../" + rel, "utf8");

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubDom();
});
afterEach(async () => {
  await unmountWritings();
  await unmountAll();
  resetComposerForTest();
});

const askDialog = () => screen.queryByRole("alertdialog", { name: askWords.question });
const forwardBody = () => screen.queryByRole("textbox", { name: messages.write.reply.forwardText });
const press = (button: HTMLElement) => act(async () => { fireEvent.click(button); });

describe("the forward ask stands in the dock until it is answered", () => {
  it("says why the message was flagged and asks once — the editor is not there yet", async () => {
    const flagged = message("m1", {
      sensitivity: { sensitive: true, category: "otp", no_ai: true, no_forward: true, no_kb: true, priority: true },
    });
    const writing = await mountWriting({ messages: [flagged], hash: "#/ohbox", sheet: [flagged.id] });
    const open = async () => {
      await act(async () => { writing.now().openForward(flagged.id); });
      await rounds(6);
    };
    await open();
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(askDialog()?.textContent).toContain(askWords.otp);
    expect(forwardBody()).toBeNull();
    const cancel = within(askDialog()!).getByRole("button", { name: askWords.cancel });
    expect(document.activeElement).toBe(cancel);
    await press(cancel);
    expect(askDialog()).toBeNull();
    expect(forwardBody()).toBeNull();

    await open();
    await press(within(askDialog()!).getByRole("button", { name: askWords.confirm }));
    await waitFor(() => expect(forwardBody()).not.toBeNull());
    expect(askDialog()).toBeNull();
    expect(writing.sent.filter((entry) => entry.kind === "mail_send")).toEqual([]);
  });

  it("with no ask pending the dock is the forward editor", async () => {
    const letter = message("m1");
    const writing = await mountWriting({ messages: [letter], hash: "#/ohbox", sheet: [letter.id] });
    await act(async () => { writing.now().openForward(letter.id); });
    await rounds(6);
    expect(askDialog()).toBeNull();
    expect(forwardBody()).not.toBeNull();
  });

  it("both catalogues carry every ask sentence", () => {
    const de = JSON.parse(source("apps/webapp/messages/de.json")) as typeof messages;
    const keys = ["otp", "verification", "password_reset", "security_alert", "sensitive", "question", "confirm", "cancel"];
    expect(Object.keys(messages.write.reply.ask).sort()).toEqual([...keys].sort());
    expect(Object.keys(de.write.reply.ask).sort()).toEqual([...keys].sort());
    for (const k of keys) expect((de.write.reply.ask as Record<string, string>)[k]).not.toBe((messages.write.reply.ask as Record<string, string>)[k]);
  });
});

describe("census: every Forward door reads the one helper", () => {
  it.each(["action bar", "message menu", "keyboard"] as const)(
    "%s gates Forward on forwardOffered and never on the flag or the mirror",
    async (door) => {
      const flagged = message("m1", {
        sensitivity: { sensitive: true, category: "otp", no_ai: true, no_forward: true, no_kb: true, priority: true },
      });
      const shell = await mountShell("#/ohbox", [flagged], []);
      await shellPress(messageRow(shell.el, flagged.id), "open the flagged letter");
      const reader = await screen.findByRole("region", { name: "Open message" });
      if (door === "action bar") {
        const actions = within(reader).getByRole("toolbar", { name: "Actions" });
        await shellPress(within(actions).getByRole("button", { name: "Forward" }), "Forward");
      } else if (door === "message menu") {
        await shellPress(within(reader).getByRole("button", { name: "Message" }), "Message menu");
        await shellPress(screen.getByRole("menuitem", { name: "Forward" }), "Forward");
      } else {
        await act(async () => {
          fireEvent.keyDown(document, { key: "F", code: "KeyF", shiftKey: true });
        });
      }

      const warning = await screen.findByRole("alertdialog", { name: askWords.question });
      expect(warning.textContent).toContain(askWords.otp);
      expect(forwardBody()).toBeNull();
      await shellPress(within(warning).getByRole("button", { name: askWords.confirm }), askWords.confirm);
      expect(await screen.findByRole("textbox", { name: messages.write.reply.forwardText })).toBeTruthy();
      expect(askDialog()).toBeNull();
      expect(shell.sent.filter((entry) => entry.kind === "mail_send")).toEqual([]);
    },
  );

  it("the press decides in forwardPress — the shell's openForward and the phone's reader model", async () => {
    const flagged = message("warning", {
      sensitivity: {
        sensitive: true,
        category: "security_alert",
        no_ai: true,
        no_forward: true,
        no_kb: true,
        priority: true,
      },
    });
    const writing = await mountWriting({ messages: [flagged], hash: "#/ohbox", sheet: [flagged.id] });
    await act(async () => { writing.now().openForward(flagged.id); });
    const warning = await screen.findByRole("alertdialog", { name: askWords.question });
    expect(warning.textContent).toContain(askWords.security_alert);
    expect(forwardBody()).toBeNull();
    await press(within(warning).getByRole("button", { name: askWords.cancel }));
    expect(forwardBody()).toBeNull();
    expect(writing.sent.filter((entry) => entry.kind === "mail_send")).toEqual([]);
  });
});
