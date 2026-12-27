/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyLetterSelection, selectWholeLetter } from "../src/letter-focus";

/**
 * The menu's Copy must survive a page command that is missing or broken: the letter's own frame
 * command still runs, and a frame that fails too answers false instead of throwing.
 */

let frame: HTMLIFrameElement | null = null;
let inner: Document | null = null;
let frameExec: ReturnType<typeof vi.fn>;
let docExec: typeof document.execCommand;

function letter(text: string): void {
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  document.body.append(frame);
  inner = frame.contentDocument;
  inner!.body.textContent = text;
  selectWholeLetter(frame);
  frameExec = vi.fn(() => true);
  inner!.execCommand = frameExec;
}

beforeEach(() => {
  docExec = document.execCommand;
});

afterEach(() => {
  document.execCommand = docExec;
  document.getSelection()?.removeAllRanges();
  inner?.getSelection()?.removeAllRanges();
  frame?.remove();
  frame = null;
  inner = null;
});

describe("Copy when the page command cannot run", () => {
  it("falls to the letter's frame when the page has no copy command", () => {
    letter("TRAIN");
    document.execCommand = undefined as unknown as typeof document.execCommand;
    expect(copyLetterSelection(frame!)).toBe(true);
    expect(frameExec).toHaveBeenCalledTimes(1);
    expect(frameExec).toHaveBeenCalledWith("copy");
  });

  it("falls to the letter's frame when the page command throws", () => {
    letter("TRAIN");
    document.execCommand = vi.fn(() => {
      throw new DOMException("blocked", "InvalidStateError");
    });
    expect(copyLetterSelection(frame!)).toBe(true);
    expect(frameExec).toHaveBeenCalledTimes(1);
  });

  it("answers false when the letter's frame throws too", () => {
    letter("TRAIN");
    document.execCommand = vi.fn(() => false);
    inner!.execCommand = vi.fn(() => {
      throw new DOMException("blocked", "InvalidStateError");
    });
    expect(copyLetterSelection(frame!)).toBe(false);
  });

  it("keeps the page's answer when the page command runs", () => {
    letter("TRAIN");
    document.execCommand = vi.fn(() => true);
    const spy = vi.fn(() => false);
    inner!.execCommand = spy;
    expect(copyLetterSelection(frame!)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });
});