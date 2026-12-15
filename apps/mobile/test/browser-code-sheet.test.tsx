/** @vitest-environment jsdom */
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BrowserCodeSheet } from "../src/ui/BrowserCodeSheet";
import { BrowserCodeContext } from "../src/net/connection";

const clipboard = vi.hoisted(() => ({ getString: vi.fn(async () => "3".repeat(6)) }));
vi.mock("react-native", () => ({
  Clipboard: clipboard,
  TextInput: ({ value }: { value: string }) => h("input", { value, readOnly: true }),
}));
vi.mock("../src/net/connection", async () => ({ BrowserCodeContext: (await import("react")).createContext(null) }));
vi.mock("../src/theme", () => ({ useTheme: () => ({ type: {}, c: {} }) }));
vi.mock("../src/ui/Sheet", () => ({ Sheet: "div" }));
vi.mock("../src/ui/base", () => ({
  Txt: "span",
  Button: ({ label, onPress, disabled }: { label: string; onPress(): void; disabled?: boolean }) =>
    h("button", { onClick: onPress, disabled }, label),
}));
vi.mock("../src/copy", () => ({
  Copy: { signInBrowserPaste: "Paste code", signInBrowserVerify: "Verify", signInBrowserCode: "Browser code" },
}));

it("shows the copied browser code on request and waits for explicit verification", async () => {
  const el = document.createElement("div");
  const root = createRoot(el);
  const answer = vi.fn();
  try {
    await act(async () => root.render(h(BrowserCodeContext.Provider, {
      value: { incorrect: false, answer }, children: h(BrowserCodeSheet),
    })));
    const press = async (label: string) => {
      const button = Array.from(el.querySelectorAll("button")).find(b => b.textContent === label);
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    expect(clipboard.getString).not.toHaveBeenCalled();
    await press("Paste code");
    expect(el.querySelector("input")!.value === "3".repeat(6)).toBe(true);
    expect(answer).not.toHaveBeenCalled();
    await press("Verify");
    expect(answer.mock.calls[0]?.[0] === "3".repeat(6)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});
