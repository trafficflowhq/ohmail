/** @vitest-environment jsdom */
/**
 * The split notice's answers keep their press's focus while busy and refuse a second press.
 *
 * A busy answer is still there and still holds the keys — that is the point of the busy flag in
 * `NoticeAct`: it stays where it is, off to a second press, and the person who pressed it keeps
 * their keys on it. Native `disabled` is a different state (nothing can press it) and stays tied
 * only to the `disabled` flag.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

afterEach(cleanup);

describe("the split notice's busy answer", () => {
  it("keeps the press's focus on the busy round press and refuses its second press", () => {
    const press = vi.fn();
    const view = render(
      <Notice place="bar" title="Sync" compact="split" acts={[{ label: "Retry", onPress: press }]} />,
    );
    const button = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;

    button.focus();
    expect(document.activeElement).toBe(button);

    view.rerender(
      <Notice
        place="bar"
        title="Sync"
        compact="split"
        acts={[{ label: "Retry", onPress: press, busy: true }]}
      />,
    );
    // Same node, still focused, said busy and off to a press.
    const busyButton = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;
    expect(busyButton).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // Not natively disabled: the flag guards the press, the disabled flag stays its own state.
    expect(button.disabled).toBe(false);

    button.click();
    expect(press).toHaveBeenCalledTimes(0);

    view.rerender(
      <Notice place="bar" title="Sync" compact="split" acts={[{ label: "Retry", onPress: press }]} />,
    );
    const idle = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;
    expect(idle.getAttribute("aria-busy")).toBe(null);
    expect(idle.getAttribute("aria-disabled")).toBe(null);
    idle.click();
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("applies busy to the quiet answer beside the press, independently of it", () => {
    const press = vi.fn();
    const quietPress = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="Sync"
        compact="split"
        acts={[
          { label: "Sync now", onPress: press },
          { label: "Dismiss", onPress: quietPress, kind: "quiet" },
        ]}
      />,
    );
    const quietButton = view.container.querySelector<HTMLButtonElement>("button.oh-split-quiet")!;
    const pressButton = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;

    quietButton.focus();
    quietButton.click();
    expect(quietPress).toHaveBeenCalledTimes(1);

    view.rerender(
      <Notice
        place="bar"
        title="Sync"
        compact="split"
        acts={[
          { label: "Sync now", onPress: press, busy: true },
          { label: "Dismiss", onPress: quietPress, kind: "quiet" },
        ]}
      />,
    );
    const busyPress = view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;
    const idleQuiet = view.container.querySelector<HTMLButtonElement>("button.oh-split-quiet")!;
    expect(busyPress.getAttribute("aria-busy")).toBe("true");
    expect(busyPress.getAttribute("aria-disabled")).toBe("true");
    expect(busyPress.disabled).toBe(false);
    expect(idleQuiet.getAttribute("aria-busy")).toBe(null);

    busyPress.click();
    expect(press).toHaveBeenCalledTimes(0);
    idleQuiet.click();
    expect(quietPress).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(idleQuiet);
  });

  it("keeps a disabled idle answer natively disabled, without the busy marks", () => {
    const press = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="Sync"
        compact="split"
        acts={[
          { label: "Retry", onPress: press },
          { label: "Later", onPress: vi.fn(), kind: "quiet", disabled: true },
        ]}
      />,
    );
    const quietButton = view.container.querySelector<HTMLButtonElement>("button.oh-split-quiet")!;
    expect(quietButton.disabled).toBe(true);
    expect(quietButton.getAttribute("aria-busy")).toBe(null);
    expect(quietButton.getAttribute("aria-disabled")).toBe(null);
    expect(press).toHaveBeenCalledTimes(0);
  });
});
