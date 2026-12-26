/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelpContactPane } from "../../../src/settings/help/index.js";
import { drawn, said } from "./words.js";

// React must know act is in charge, or it warns and may mis-batch updates.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(cleanup);

const host = { surface: "web", version: "2.0.0", commit: null, mailtoLeaves: true } as const;

describe("the latest copy keeps its word", () => {
  it("holds the confirmation for the latest press when an earlier one fails late", async () => {
    let resolveDiag: (written: boolean) => void = () => {};
    let resolveAddr: (written: boolean) => void = () => {};
    const diagPending = new Promise<boolean>((resolve) => {
      resolveDiag = resolve;
    });
    const addrPending = new Promise<boolean>((resolve) => {
      resolveAddr = resolve;
    });
    // The diagnostics text carries the version; the address text does not.
    const copyText = vi.fn((text: string) => (text.includes("2.0.0") ? diagPending : addrPending));
    drawn(<HelpContactPane host={host} mailboxes={[]} onWrite={null} os={null} copyText={copyText} />);
    fireEvent.click(screen.getByRole("button", { name: said("en", "help", "copyDiag") }));
    fireEvent.click(screen.getByRole("button", { name: said("en", "help", "copyAddress") }));
    await act(async () => {
      resolveAddr(true);
      await addrPending;
    });
    await act(async () => {
      resolveDiag(false);
      await diagPending;
    });
    expect(screen.getByRole("button", { name: said("en", "help", "copied") })).toBeTruthy();
    expect(screen.getByRole("button", { name: said("en", "help", "copyDiag") })).toBeTruthy();
  });

  it("confirms a single diagnostics copy", async () => {
    let resolveDiag: (written: boolean) => void = () => {};
    const diagPending = new Promise<boolean>((resolve) => {
      resolveDiag = resolve;
    });
    const copyText = vi.fn(() => diagPending);
    drawn(<HelpContactPane host={host} mailboxes={[]} onWrite={null} os={null} copyText={copyText} />);
    fireEvent.click(screen.getByRole("button", { name: said("en", "help", "copyDiag") }));
    await act(async () => {
      resolveDiag(true);
      await diagPending;
    });
    expect(screen.getByRole("button", { name: said("en", "help", "copied") })).toBeTruthy();
    expect(screen.getByRole("button", { name: said("en", "help", "copyAddress") })).toBeTruthy();
  });
});
