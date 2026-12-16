/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActionEdit as NeedsActionEdit,
  ActionSettings as NeedsActionView,
} from "@ohmail/app-logic/action";
import * as actionWire from "../../../src/action/wire.js";
import { NeedsActionSheet } from "../../../src/settings/needs-action/index.js";
import type { ScreenerNeedsAction } from "../../../src/settings/screener/index.js";
import { drawn, said } from "./words.js";

/*
 * SETTINGS › NEEDS ACTION: its own section, after the Screener. One switch, off until turned on, the short
 * sentence of what it does; once on, the senders it never checks, added by typing or by one press on a recent
 * sender, and taken off by one press on ×. Without AI the sentence says why and the switch cannot be turned on.
 */

afterEach(cleanup);

const settle = () => act(async () => {});
const words = (lang: "en" | "de", key: string) => said(lang, "settingsScreener", `needsAction.${key}`);
const seen = (text: string) => (document.body.textContent ?? "").includes(text);

/** A server held in memory: the edits it was handed, and the view each answers. */
function server(start: Partial<NeedsActionView> = {}) {
  let view: NeedsActionView = {
    on: false,
    aiEnabled: true,
    aiUnavailable: null,
    excluded: [],
    recent: [],
    ...start,
  };
  const edits: NeedsActionEdit[] = [];
  const change = vi.fn(async (edit: NeedsActionEdit) => {
    edits.push(edit);
    if (edit.kind === "enable")
      view = { ...view, on: edit.enabled, screened: edit.enabled && view.screened === true };
    if (edit.kind === "screened") view = { ...view, screened: edit.enabled };
    if (edit.kind === "exclude") {
      view = {
        ...view,
        excluded: [...view.excluded, { value: edit.value, learned: false }],
        recent: view.recent.filter((d) => d !== edit.value),
      };
    }
    if (edit.kind === "include")
      view = { ...view, excluded: view.excluded.filter((e) => e.value !== edit.value) };
    return view;
  });
  const read = vi.fn(async () => view);
  const needsAction: ScreenerNeedsAction = { metered: true, read, change };
  return { needsAction, edits };
}

describe("Settings › Needs action", () => {
  it("is off until turned on, and says in one short sentence what it does", async () => {
    const { needsAction, edits } = server();
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    const toggle = screen.getByRole("switch", { name: words("en", "switch") });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(seen(words("en", "description"))).toBe(true);
    expect(seen(words("en", "excluded"))).toBe(false);
    fireEvent.click(toggle);
    await settle();
    expect(edits).toEqual([{ kind: "enable", enabled: true }]);
    expect(screen.getByRole("switch", { name: words("en", "switch") }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(seen(words("en", "price"))).toBe(true);
    expect(seen(words("en", "excluded"))).toBe(true);
  });

  it("offers Also check Screened out only while the check is on, off by default, with what it costs", async () => {
    const { needsAction, edits } = server();
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    expect(screen.queryByRole("switch", { name: words("en", "screened") })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: words("en", "switch") }));
    await settle();
    const screened = screen.getByRole("switch", { name: words("en", "screened") });
    expect(screened.getAttribute("aria-checked")).toBe("false");
    expect(seen(words("en", "screenedNote"))).toBe(true);
    fireEvent.click(screened);
    await settle();
    expect(edits).toEqual([
      { kind: "enable", enabled: true },
      { kind: "screened", enabled: true },
    ]);
    expect(screen.getByRole("switch", { name: words("en", "screened") }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("switch", { name: words("en", "switch") }));
    await settle();
    expect(screen.queryByRole("switch", { name: words("en", "screened") })).toBeNull();
  });

  it.each(["no_model", "no_model_here", "disabled"] as const)(
    "keeps learned exclusions removable while Action is unavailable (%s)",
    async (aiUnavailable) => {
      const { needsAction, edits } = server({
        on: true,
        aiEnabled: aiUnavailable !== "disabled",
        aiUnavailable,
        excluded: [{ value: "paperbird.example", learned: true }],
      });
      drawn(<NeedsActionSheet needsAction={needsAction} />);
      await settle();
      expect(screen.getByRole("switch", { name: words("en", "switch") }).getAttribute("aria-checked")).toBe(
        "true",
      );
      expect(screen.queryByRole("switch", { name: words("en", "screened") })).toBeNull();
      expect(seen(words("en", "learned"))).toBe(true);
      fireEvent.click(
        screen.getByRole("button", { name: "Remove paperbird.example from the exclusion list." }),
      );
      await settle();
      expect(edits).toEqual([{ kind: "include", value: "paperbird.example" }]);
      expect(seen("paperbird.example")).toBe(false);
    },
  );

  it("adds a typed sender, adds a recent one with one press, and takes one off with ×", async () => {
    const { needsAction, edits } = server({
      on: true,
      excluded: [{ value: "makersdozen.example", learned: true }],
      recent: ["paperbird.example"],
    });
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    expect(seen(words("en", "learned"))).toBe(true);

    fireEvent.change(screen.getByLabelText(words("en", "add")), { target: { value: " hostwerk.example " } });
    fireEvent.click(screen.getByRole("button", { name: words("en", "addAction") }));
    await settle();
    expect((screen.getByLabelText(words("en", "add")) as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Exclude paperbird.example" }));
    await settle();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove makersdozen.example from the exclusion list." }),
    );
    await settle();

    expect(edits).toEqual([
      { kind: "exclude", value: "hostwerk.example" },
      { kind: "exclude", value: "paperbird.example" },
      { kind: "include", value: "makersdozen.example" },
    ]);
    expect(seen("makersdozen.example")).toBe(false);
    expect(seen("hostwerk.example")).toBe(true);
  });

  it("after × the keys go to the next sender's ×, and after the last one to the field", async () => {
    const { needsAction } = server({
      on: true,
      excluded: [
        { value: "hostwerk.example", learned: false },
        { value: "makersdozen.example", learned: false },
      ],
    });
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    const first = screen.getByRole("button", { name: "Remove hostwerk.example from the exclusion list." });
    first.focus();
    fireEvent.click(first);
    await settle();
    const next = screen.getByRole("button", { name: "Remove makersdozen.example from the exclusion list." });
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    await settle();
    expect(document.activeElement).toBe(screen.getByLabelText(words("en", "add")));
  });

  it("keeps the focus in the field after Enter, and a second Enter while it saves adds nothing twice", async () => {
    const { needsAction, edits } = server({ on: true });
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    const field = screen.getByLabelText(words("en", "add")) as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: "hostwerk.example" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(document.activeElement).toBe(field);
    expect(field.disabled).toBe(false);
    await settle();
    expect(edits).toEqual([{ kind: "exclude", value: "hostwerk.example" }]);
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
  });

  it("says under the excluded senders that they hold for every mailbox of the account, in English and German", async () => {
    for (const lang of ["en", "de"] as const) {
      const { needsAction } = server({
        on: true,
        excluded: [{ value: "makersdozen.example", learned: false }],
      });
      drawn(<NeedsActionSheet needsAction={needsAction} />, lang);
      await settle();
      const sentence = words(lang, "excludedEverywhere");
      const note = screen.getByText(sentence);
      const sender = screen.getByText("makersdozen.example");
      const field = screen.getByLabelText(words(lang, "add"));
      expect(sender.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      expect(note.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      cleanup();
    }
    expect(words("en", "excludedEverywhere")).toBe("Excluded senders apply to all your mailboxes.");
    expect(words("de", "excludedEverywhere")).toBe("Ausgenommene Absender gelten für alle deine Postfächer.");
  });

  it("says Not action under a sender that a Not action taught, and offers no recent sender that is already excluded", async () => {
    const { needsAction } = server({
      on: true,
      excluded: [
        { value: "printblitz.example", learned: false },
        { value: "no-reply@cinderlock.example", learned: true },
      ],
      recent: ["printblitz.example", "dealwelle.example"],
    });
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    expect(words("en", "learned")).toBe("Not action");
    const notes = screen.getAllByText("Not action");
    expect(notes).toHaveLength(1);
    const follows = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(screen.getByText("no-reply@cinderlock.example"), notes[0]!)).toBe(true);
    expect(
      follows(screen.getByText("printblitz.example"), screen.getByText("no-reply@cinderlock.example")),
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: words("en", "pick").replace("{value}", "printblitz.example") }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Exclude dealwelle.example" })).toBeTruthy();
  });

  it("cannot be turned on without AI, and says why", async () => {
    const { needsAction, edits } = server({ aiEnabled: false, aiUnavailable: "disabled" });
    const openAiSettings = vi.fn();
    drawn(<NeedsActionSheet needsAction={{ ...needsAction, openAiSettings }} />, "de");
    await settle();
    const toggle = screen.getByRole("switch", { name: words("de", "switch") });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(seen(words("de", "aiDisabled"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: words("de", "openAiSettings") }));
    expect(openAiSettings).toHaveBeenCalledOnce();
    expect(edits).toEqual([]);
  });

  it("on a computer without a model, cannot be turned on and says where to choose one", async () => {
    const { needsAction, edits } = server({ aiUnavailable: "no_model_here" });
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();
    const toggle = screen.getByRole("switch", { name: words("en", "switch") });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(seen(words("en", "noModelHere"))).toBe(true);
    expect(seen(words("en", "noModel"))).toBe(false);
    fireEvent.click(toggle);
    await settle();
    expect(edits).toEqual([]);
  });

  it("keeps an invalid sender for correction and excludes the corrected domain once", async () => {
    for (const lang of ["en", "de"] as const) {
      const { needsAction, edits } = server({ on: true });
      drawn(<NeedsActionSheet needsAction={needsAction} />, lang);
      await settle();
      const field = screen.getByLabelText(words(lang, "add")) as HTMLInputElement;
      fireEvent.change(field, { target: { value: "not a sender" } });
      fireEvent.click(screen.getByRole("button", { name: words(lang, "addAction") }));
      await settle();
      expect(edits).toEqual([]);
      expect(field.value).toBe("not a sender");
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByRole("alert").textContent).toContain(words(lang, "invalidSender"));
      expect(seen(words(lang, "failed"))).toBe(false);

      fireEvent.change(field, { target: { value: "hostwerk.example" } });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(field.hasAttribute("aria-invalid")).toBe(false);
      fireEvent.keyDown(field, { key: "Enter" });
      await settle();
      expect(edits).toEqual([{ kind: "exclude", value: "hostwerk.example" }]);
      expect(screen.getAllByText("hostwerk.example")).toHaveLength(1);
      expect(field.value).toBe("");
      expect(seen(words(lang, "invalidSender"))).toBe(false);
      expect(seen(words(lang, "failed"))).toBe(false);
      cleanup();
    }
  });

  it("says so when the server refuses, and keeps what was typed", async () => {
    const { needsAction } = server({ on: true });
    const refused = { ...needsAction, change: vi.fn(async () => Promise.reject(new Error("refused"))) };
    drawn(<NeedsActionSheet needsAction={refused} />);
    await settle();
    fireEvent.change(screen.getByLabelText(words("en", "add")), { target: { value: "hostwerk.example" } });
    fireEvent.click(screen.getByRole("button", { name: words("en", "addAction") }));
    await settle();
    expect(refused.change).toHaveBeenCalledOnce();
    expect(seen(words("en", "failed"))).toBe(true);
    expect((screen.getByLabelText(words("en", "add")) as HTMLInputElement).value).toBe("hostwerk.example");
  });

  it("has every sentence in English and German", () => {
    for (const key of [
      "switch",
      "description",
      "noModel",
      "aiDisabled",
      "price",
      "excluded",
      "add",
      "screened",
      "screenedNote",
      "learned",
      "offReport",
      "excludedReport",
      "includedReport",
      "summaryAllRead",
    ]) {
      expect(words("de", key)).not.toBe(words("en", key));
    }
    expect(words("en", "description")).toBe("Checks new mail in News and Receipts.");
    expect(words("de", "description")).toBe("Prüft neue Mails in News und Belege.");
    expect(said("de", "settings", "needsAction")).not.toBe(said("en", "settings", "needsAction"));
  });
});

it("keeps the confirmed switch after an edit even if the previous read is stale", async () => {
  const { needsAction } = server();
  const previous = await needsAction.read();
  drawn(<NeedsActionSheet needsAction={{ ...needsAction, read: async () => previous }} />);
  await settle();
  const toggle = screen.getByRole("switch", { name: words("en", "switch") });
  fireEvent.click(toggle);
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

it("retries one lost Action response with the same identity and gives the next press its own", async () => {
  const { screeningVia } = await import("../../../src/host/screening-wire.js");
  const operations: (string | null)[] = [];
  const wire = screeningVia(async (_, init) => {
    operations.push(new Headers(init?.headers).get("idempotency-key"));
    if (operations.length === 1) throw new TypeError("connection lost");
    return Response.json(await server().needsAction.read());
  });
  await wire.changeNeedsAction!({ kind: "enable", enabled: false });
  await wire.changeNeedsAction!({ kind: "enable", enabled: false });
  expect(operations).toHaveLength(3);
  expect(operations[0]).toBeTruthy();
  expect(operations[1]).toBe(operations[0]);
  expect(operations[2]).not.toBe(operations[0]);
});

it("keeps the last confirmed settings when a refresh fails and clears the warning after recovery", async () => {
  const { needsAction } = server({ on: true });
  const { rerender } = drawn(<NeedsActionSheet needsAction={needsAction} />);
  await settle();
  const failed = async () => {
    throw new Error("read unavailable");
  };
  rerender(<NeedsActionSheet needsAction={{ ...needsAction, read: failed }} />);
  await settle();
  expect(seen(words("en", "failed"))).toBe(true);
  expect(screen.getByRole("switch", { name: words("en", "switch") }).getAttribute("aria-checked")).toBe(
    "true",
  );
  rerender(<NeedsActionSheet needsAction={needsAction} />);
  await settle();
  expect(seen(words("en", "failed"))).toBe(false);
});

it("cannot publish an old edit after the settings source changed", async () => {
  const { needsAction } = server();
  let finish!: (next: NeedsActionView) => void;
  const change = () =>
    new Promise<NeedsActionView>((resolve) => {
      finish = resolve;
    });
  const { rerender } = drawn(<NeedsActionSheet needsAction={{ ...needsAction, change }} />);
  await settle();
  const toggle = screen.getByRole("switch", { name: words("en", "switch") });
  fireEvent.click(toggle);
  const replacement = server().needsAction;
  rerender(<NeedsActionSheet needsAction={replacement} />);
  await settle();
  finish({ ...(await needsAction.read()), on: true });
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("ignores a refresh that arrives after a newer press has finished", async () => {
  const { needsAction } = server();
  const previous = await needsAction.read();
  let finish!: (view: NeedsActionView) => void;
  const read = () =>
    new Promise<NeedsActionView>((resolve) => {
      finish = resolve;
    });
  const { rerender } = drawn(<NeedsActionSheet needsAction={needsAction} />);
  await settle();
  rerender(<NeedsActionSheet needsAction={{ ...needsAction, read }} />);
  await settle();
  const toggle = screen.getByRole("switch", { name: words("en", "switch") });
  fireEvent.click(toggle);
  await settle();
  finish(previous);
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

it("reads the latest synced switch after a delayed Action save", async () => {
  const synced = vi.spyOn(actionWire, "useSyncedActionSettings").mockReturnValue(null);
  try {
    const { needsAction } = server();
    let finish!: (view: NeedsActionView) => void;
    const change = () =>
      new Promise<NeedsActionView>((resolve) => {
        finish = resolve;
      });
    const source = { ...needsAction, change };
    const { rerender } = drawn(<NeedsActionSheet needsAction={source} />);
    await settle();
    const toggle = screen.getByRole("switch", { name: words("en", "switch") });
    fireEvent.click(toggle);
    const current = { needsActionOn: false } as ReturnType<typeof actionWire.useSyncedActionSettings>;
    synced.mockReturnValue(current);
    rerender(<NeedsActionSheet needsAction={source} />);
    await settle();
    expect(needsAction.read).toHaveBeenCalledOnce();
    finish({ on: true, aiEnabled: true, excluded: [], recent: [] });
    await settle();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(needsAction.read).toHaveBeenCalledTimes(2);
  } finally {
    synced.mockRestore();
  }
});
