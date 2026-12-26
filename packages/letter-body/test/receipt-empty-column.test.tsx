/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { BodyText } from "../src/BodyText";

/**
 * A receipt whose middle column is empty still lines its values up: the gap carries a tab, and
 * collapsing it would lose the empty column. Such a block must render as a pre node.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function render(text: string): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(React.createElement(BodyText, { text }));
  });
  return host;
}

describe("empty columns in plain-text receipts", () => {
  it("a row with a double tab keeps its empty column in a pre block", async () => {
    const text = "Tea\t\t3\nCake\t\t4";
    const host = await render(text);
    const pre = host.querySelector(".msg-pre");
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toBe(text);
  });

  it("a single space before a tab still counts as a column gap", async () => {
    const text = "Tea \t3\nCake\t 4";
    const host = await render(text);
    const pre = host.querySelector(".msg-pre");
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toBe(text);
  });

  it("two spaces alone stay prose", async () => {
    const host = await render("Tea  3\nCake  4");
    expect(host.querySelector(".msg-pre")).toBeNull();
    expect(host.querySelector(".msg-p")).not.toBeNull();
  });
});