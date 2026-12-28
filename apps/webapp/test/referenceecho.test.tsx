// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LastResort } from "../app/last-resort";

vi.mock("../app/error-report", () => ({ reportRenderError: vi.fn() }));

type Deferred = { promise: Promise<void>; resolve: () => void };

const deferred = (): Deferred => {
  let settle!: () => void;
  const promise = new Promise<void>((settleIt) => { settle = settleIt; });
  return { promise, resolve: settle };
};

let writes: string[] = [];
let pending: Deferred | null = null;

const stubbedClipboard = {
  writeText: (text: string) => {
    writes.push(text);
    return pending ? pending.promise : Promise.resolve();
  },
};

const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

beforeEach(() => {
  writes = [];
  pending = null;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: stubbedClipboard });
});

afterEach(() => {
  cleanup();
  if (originalDescriptor) Object.defineProperty(navigator, "clipboard", originalDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
});

describe("the reference copy button", () => {
  it("never lets a slow copy for the earlier reference label the new one copied", async () => {
    const wait = deferred();
    pending = wait;
    const view = render(<LastResort digest="first" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy · Kopieren" }));
    view.rerender(<LastResort digest="second" />);
    await act(async () => { wait.resolve(); });
    expect(writes).toEqual(["first"]);
    expect(screen.queryByRole("button", { name: "Copied · Kopiert" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy · Kopieren" })).toBeTruthy();
  });

  it("shows copied only after the write succeeds and starts fresh on the next reference", async () => {
    const view = render(<LastResort digest="first" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy · Kopieren" }));
    await screen.findByRole("button", { name: "Copied · Kopiert" });
    view.rerender(<LastResort digest="second" />);
    expect(screen.getByRole("button", { name: "Copy · Kopieren" })).toBeTruthy();
    expect(writes).toEqual(["first"]);
  });
});