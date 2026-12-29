/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "../../src/base/index.js";

afterEach(cleanup);

function Activity({
  busy,
  settings,
  kind,
  onClose,
  onPull,
}: {
  busy: boolean;
  settings?: boolean;
  kind: "card" | "context";
  onClose: () => void;
  onPull: () => void;
}) {
  return (
    <Menu open kind={kind} label="Activity" onClose={onClose}>
      <MenuItem disabled={busy} onPress={onPull}>
        Check now
      </MenuItem>
      {settings ? <MenuItem onPress={() => {}}>Settings</MenuItem> : null}
    </Menu>
  );
}

const pullRow = () => screen.getByRole("menuitem", { name: "Check now" });
const settingsRow = () => screen.getByRole("menuitem", { name: "Settings" });

describe("the keyboard in a busy activity card", () => {
  it("a card keeps the dialog itself when the focused Check now turns off", () => {
    const onClose = vi.fn();
    const onPull = vi.fn();
    const { rerender } = render(<Activity busy={false} kind="card" onClose={onClose} onPull={onPull} />);
    const dialog = screen.getByRole("dialog", { name: "Activity" });
    pullRow().focus();
    expect(document.activeElement).toBe(pullRow());
    rerender(<Activity busy kind="card" onClose={onClose} onPull={onPull} />);
    expect(document.activeElement).toBe(dialog);
    expect(screen.getByRole("dialog", { name: "Activity" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Settings keeps its focus in a card, and a context menu still moves on", () => {
    const onClose = vi.fn();
    const onPull = vi.fn();
    const { rerender } = render(
      <Activity busy={false} settings kind="card" onClose={onClose} onPull={onPull} />,
    );
    settingsRow().focus();
    rerender(<Activity busy settings kind="card" onClose={onClose} onPull={onPull} />);
    expect(document.activeElement).toBe(settingsRow());

    cleanup();
    const second = render(
      <Activity busy={false} settings kind="context" onClose={onClose} onPull={onPull} />,
    );
    pullRow().focus();
    second.rerender(<Activity busy settings kind="context" onClose={onClose} onPull={onPull} />);
    expect(document.activeElement).toBe(settingsRow());
  });
});
