// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent, ReactNode } from "react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";
import type { PaletteRowProps } from "../../src/base/Overlays/PaletteRow.js";

const drawn = vi.hoisted(() => [] as string[]);

vi.mock("../../src/base/Overlays/Overlay.js", () => ({
  Overlay: ({
    children,
    onKey,
  }: {
    children?: ReactNode;
    onKey?: (e: KeyboardEvent<HTMLDivElement>) => boolean;
  }) => <div onKeyDown={onKey}>{children}</div>,
}));

vi.mock("../../src/base/Overlays/PaletteRow.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/base/Overlays/PaletteRow.js")>();
  function CountingRow(props: PaletteRowProps) {
    drawn.push(props.command.id);
    return <original.PaletteRow {...props} />;
  }
  return { PaletteRow: CountingRow };
});

afterEach(cleanup);

const commands: PaletteCommand[] = [
  { id: "a", label: "a", icon: "tags" },
  { id: "b", label: "b", icon: "tags" },
  { id: "c", label: "c", icon: "tags" },
  { id: "d", label: "d", icon: "tags" },
  { id: "e", label: "e", icon: "tags" },
];

function element(onRun: (id: string) => void) {
  return (
    <Palette
      open
      label="Tags"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={commands}
      onRun={onRun}
      empty="Empty"
      onClose={vi.fn()}
    />
  );
}

describe("moving through a long list of tag commands", () => {
  it("redraws only the rows whose mark or callback changed", () => {
    const onRun = vi.fn();
    const box = render(element(onRun));
    drawn.length = 0;

    drawn.length = 0;
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(drawn).toEqual(["a", "b"]);
    let options = screen.getAllByRole("option");
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(options[1]!.id);

    drawn.length = 0;
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(drawn).toEqual(["b", "c"]);
    options = screen.getAllByRole("option");
    expect(options[2]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(options[2]!.id);

    drawn.length = 0;
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowUp" });
    expect(drawn).toEqual(["b", "c"]);
    options = screen.getAllByRole("option");
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(options[1]!.id);

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("b");

    const nextRun = vi.fn();
    box.rerender(element(nextRun));
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(nextRun).toHaveBeenCalledTimes(1);
    expect(nextRun).toHaveBeenCalledWith("b");
    expect(onRun).toHaveBeenCalledTimes(1);
  });
});
