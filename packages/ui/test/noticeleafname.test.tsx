/** @vitest-environment jsdom */
/**
 * The scrollable list in the details dialog takes the keys by Tab, so it needs a name: the dialog's own sentence.
 * A plain dialog with a boolean list keeps its body out of the Tab cycle and unnamed, as before.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dialog } from "../src/base/Overlays/Dialog.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the scrollable list in the details dialog carries a name", () => {
  it("is reachable by Tab under the name of the sentence", () => {
    render(
      <Dialog
        open
        onClose={() => {}}
        title="Mailbox problems"
        line="Two unavailable"
        announceLine
        list="read"
        cancel={{ label: "Close" }}
      >
        <p role="listitem">North</p>
        <p role="listitem">South</p>
      </Dialog>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    fireEvent.keyDown(close, { key: "Tab" });
    const list = screen.getByRole("list", { name: "Mailbox problems" });
    expect(document.activeElement).toBe(list);
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  });

  it("a plain dialog with a boolean list keeps its body out of the Tab cycle and unnamed", () => {
    render(
      <Dialog open onClose={() => {}} title="Details" cancel={{ label: "Close" }} list>
        <p role="listitem">One thing</p>
      </Dialog>,
    );
    const list = screen.getByRole("list");
    expect(list.tabIndex).toBe(-1);
    expect(list.getAttribute("aria-labelledby")).toBeNull();
  });
});
