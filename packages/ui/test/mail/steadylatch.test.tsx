/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switch } from "../../src/base/index.js";
import { FolderFold, RailEntry } from "../../src/mail/index.js";

afterEach(cleanup);

/** One hold of Enter: the fresh press, then a repeat of the held key. An uncancelled press acts as the click. */
const holdEnter = (el: HTMLElement) => {
  el.focus();
  if (fireEvent.keyDown(el, { key: "Enter" })) fireEvent.click(el);
  if (fireEvent.keyDown(el, { key: "Enter", repeat: true })) fireEvent.click(el);
};

const switchSetup = () => {
  const onChange = vi.fn();
  render(<Switch label="Earlier mail" on={false} onChange={onChange} />);
  return { el: screen.getByRole("switch", { name: "Earlier mail" }), spy: onChange };
};

const foldEntry = () => {
  const onPress = vi.fn();
  render(
    <RailEntry kind="fold" expanded={false} onPress={onPress}>
      Tags
    </RailEntry>,
  );
  return { el: screen.getByRole("button", { name: "Tags" }), spy: onPress };
};

const branchEntry = () => {
  const onBranch = vi.fn();
  render(
    <FolderFold
      label="Folders"
      groups={[
        { folders: [{ id: "work", name: "Work", branch: { expanded: false, label: "Work folders" } }] },
      ]}
      onBranch={onBranch}
    />,
  );
  return { el: screen.getByRole("button", { name: "Work folders" }), spy: onBranch };
};

const setups = [switchSetup, foldEntry, branchEntry] as const;

describe("a held Enter keeps one act on the switch, the fold and the folder branch", () => {
  it("one hold acts exactly once on each control", () => {
    for (const setup of setups) {
      const { el, spy } = setup();
      holdEnter(el);
      expect(spy).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it("a fresh Enter after the hold still acts once more, and a composing repeat stays uncanceled", () => {
    for (const setup of setups) {
      const { el, spy } = setup();
      holdEnter(el);
      if (fireEvent.keyDown(el, { key: "Enter" })) fireEvent.click(el);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(fireEvent.keyDown(el, { key: "Enter", repeat: true, isComposing: true })).toBe(true);
      cleanup();
    }
  });
});
