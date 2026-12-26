/** @vitest-environment jsdom */
/**
 * ESCAPE WHILE A CHARACTER IS BEING COMPOSED IS THE INPUT METHOD'S. With either composition signal
 * (isComposing, or key code 229) the rename wrapper leaves the key alone: no close, the draft stays.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TagsModel } from "@ohmail/app-logic/tags";
import { TagRename } from "../../src/tags/TagAsks.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import tagsEn from "../../messages/tags.en.json" with { type: "json" };

const TAG = {
  id: "t1",
  accountId: "acct-1",
  name: "Alt",
  hue: "moss",
  createdAt: "2026-01-01",
};

const hosts: HTMLElement[] = [];
function world() {
  const rename = vi.fn();
  const close = vi.fn();
  const model: Pick<TagsModel, "judge" | "rename"> = {
    judge: () => ({ kind: "save", name: "Neu" }),
    rename,
  };
  /* The spy sits above the render root: React listens on the root itself, where stopPropagation
     cannot hide the event from a sibling listener. */
  const host = document.createElement("div");
  const inner = document.createElement("div");
  host.appendChild(inner);
  document.body.appendChild(host);
  hosts.push(host);
  render(
    <TextProvider locale="en" messages={tagsEn as Messages} timeZone="Europe/Zurich">
      <TagRename tag={TAG} model={model} close={close} />
    </TextProvider>,
    { container: inner },
  );
  const parentSpy = vi.fn();
  host.addEventListener("keydown", parentSpy);
  return { field: screen.getByRole("textbox", { name: "Name" }), close, rename, parentSpy };
}

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  for (const host of hosts.splice(0)) host.remove();
});

describe("a tag rename keeps its edit when Escape dismisses a character candidate", () => {
  it("leaves a composing Escape alone: unprevented, bubbling, no close, the draft stays", () => {
    const { field, close, rename, parentSpy } = world();
    fireEvent.change(field, { target: { value: "Neu" } });
    parentSpy.mockClear();
    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    field.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(parentSpy).toHaveBeenCalledTimes(1);
    expect(rename).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("Neu");
  });

  it("leaves an Escape with the composition key code alone the same way", () => {
    const { field, close, rename, parentSpy } = world();
    fireEvent.change(field, { target: { value: "Neu" } });
    parentSpy.mockClear();
    const composed = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(composed, "keyCode", { value: 229 });
    field.dispatchEvent(composed);
    expect(composed.defaultPrevented).toBe(false);
    expect(parentSpy).toHaveBeenCalledTimes(1);
    expect(rename).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("Neu");
  });

  it("a plain Escape is prevented, stops at the wrapper and closes once without renaming", () => {
    const { field, close, rename, parentSpy } = world();
    fireEvent.change(field, { target: { value: "Neu" } });
    const plain = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    field.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(parentSpy).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(rename).not.toHaveBeenCalled();
  });
});
