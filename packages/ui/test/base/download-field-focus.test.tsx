/** @vitest-environment jsdom */
/**
 * When the press becomes progress, the keys stay where they are: a new field the render brings keeps
 * them, and with no new field the notice card itself takes them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Notice } from "../../src/base/Feedback/Notice.js";

afterEach(cleanup);

describe("the split notice when a download starts", () => {
  it("leaves the keys on the new field the render brings", () => {
    const press = vi.fn();
    const view = render(
      <>
        {null}
        <Notice place="rail" title="Update" compact="split" acts={[{ label: "Download", onPress: press }]} />
      </>,
    );
    const download = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;
    download.focus();
    expect(document.activeElement).toBe(download);

    view.rerender(
      <>
        <input autoFocus aria-label="Progress note" />
        <Notice place="rail" title="Update" compact="split" progressPercent={20} />
      </>,
    );
    const field = view.container.querySelector<HTMLInputElement>("input")!;
    expect(document.activeElement).toBe(field);
  });

  it("holds the keys on the notice card when no new field stands up", () => {
    const press = vi.fn();
    const view = render(
      <>
        {null}
        <Notice place="rail" title="Update" compact="split" acts={[{ label: "Download", onPress: press }]} />
      </>,
    );
    const download = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;
    download.focus();
    expect(document.activeElement).toBe(download);

    view.rerender(
      <>
        {null}
        <Notice place="rail" title="Update" compact="split" progressPercent={20} />
      </>,
    );
    const card = view.container.querySelector<HTMLElement>(".oh-split")!;
    expect(document.activeElement).toBe(card);
  });
});
