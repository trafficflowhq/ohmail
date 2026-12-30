/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement, type ChangeEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SignaturesPane,
  signaturesState,
  type SignatureEditorProps,
  type SignaturesModel,
} from "../../src/settings/signatures/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import sigEn from "../../messages/settings-signatures.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Messages = { settings: settingsEn.settings, ...sigEn } as Messages;
const G = settingsEn.settings.signatures;
const AT = "mila@brunner.example";

function mount(model: SignaturesModel) {
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <SignaturesPane model={model} />
    </TextProvider>,
  );
}
const editor = () => screen.getByRole("textbox", { name: `${G.title}: ${AT}` }) as HTMLTextAreaElement;
const sheet = () => editor().closest(".oh-settingssheet") as HTMLElement;
const saveButton = () => within(sheet()).getByRole("button", { name: G.save });

type Ask = Parameters<SignaturesModel["holdLeave"]>[0];

/** The shell's hold, captured: every press hands the guard its leave callback. */
function holdCapture() {
  const held: { ask: Ask | null } = { ask: null };
  const holdLeave = vi.fn((ask: Ask) => {
    held.ask = ask;
    return vi.fn();
  });
  return { holdLeave, press: (leave: () => void) => act(() => held.ask!(leave)) };
}

/** The pane's write over a save the test holds; the echo confirms whatever was sent. */
function heldSave() {
  let settle!: () => void;
  let fail!: (error: Error) => void;
  const writing = new Promise<void>((yes, no) => {
    settle = yes;
    fail = no;
  });
  const save = vi.fn(async () => {}).mockImplementationOnce(() => writing);
  const model: SignaturesModel = {
    ...signaturesState(),
    write: async (id, text, html) => {
      await save();
      return { signatures: { [id]: text ?? "" }, signaturesHtml: { [id]: html ?? "" } };
    },
  };
  return { model, settle, fail };
}

/** The pane's editors go read-only while a save runs; this one keeps taking keystrokes, so a draft can change mid-save. */
function liveEditor(props: SignatureEditorProps) {
  return createElement("textarea", {
    "aria-label": props.label,
    value: props.value.text,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) =>
      props.onChange({ text: event.currentTarget.value, html: "" }),
  });
}

afterEach(cleanup);

describe("Signatures, a press while a save is under way", () => {
  it("holds the press and leaves once the saved row holds the edit", async () => {
    const { model, settle } = heldSave();
    const hold = holdCapture();
    mount({ ...model, holdLeave: hold.holdLeave });
    fireEvent.change(editor(), { target: { value: "new words" } });
    fireEvent.click(saveButton());
    const leave = vi.fn();
    hold.press(leave);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    await act(async () => settle());
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
  });

  it("keeps the person when the save is refused, and a later save does not carry them off", async () => {
    const { model, fail } = heldSave();
    const hold = holdCapture();
    mount({ ...model, holdLeave: hold.holdLeave });
    fireEvent.change(editor(), { target: { value: "new words" } });
    fireEvent.click(saveButton());
    const leave = vi.fn();
    hold.press(leave);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => fail(new Error("refused")));
    expect(within(sheet()).getByText(G.failed, { exact: false })).toBeTruthy();
    expect(editor().value).toBe("new words");
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(editor().value).toBe("Mila Brunner\nStudio Brunner"));
    expect(leave).not.toHaveBeenCalled();
  });

  it("takes the waiting leave back when the draft is written on before the answer", async () => {
    const { model, settle } = heldSave();
    const hold = holdCapture();
    mount({ ...model, editor: liveEditor, holdLeave: hold.holdLeave });
    fireEvent.change(editor(), { target: { value: "first words" } });
    fireEvent.click(saveButton());
    const leave = vi.fn();
    hold.press(leave);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(editor(), { target: { value: "second words" } });
    await act(async () => settle());
    expect(leave).not.toHaveBeenCalled();
    expect(editor().value).toBe("second words");
    const again = vi.fn();
    hold.press(again);
    expect(screen.getByRole("dialog", { name: G.leaveAsk })).toBeTruthy();
    expect(again).not.toHaveBeenCalled();
  });

  it("asks as today when no save is under way", () => {
    const hold = holdCapture();
    mount({ ...signaturesState(), holdLeave: hold.holdLeave });
    fireEvent.change(editor(), { target: { value: "new words" } });
    const leave = vi.fn();
    hold.press(leave);
    const dialog = screen.getByRole("dialog", { name: G.leaveAsk });
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: G.leaveKeep }));
    expect(leave).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets a second press replace the first while the save is under way", async () => {
    const { model, settle } = heldSave();
    const hold = holdCapture();
    mount({ ...model, holdLeave: hold.holdLeave });
    fireEvent.change(editor(), { target: { value: "new words" } });
    fireEvent.click(saveButton());
    const first = vi.fn();
    const second = vi.fn();
    hold.press(first);
    hold.press(second);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => settle());
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).not.toHaveBeenCalled();
  });
});
