/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextNotKept } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("one live announcement of a failed load of the letter text", () => {
  it("leaves the outer status silent while a refusal stands, so the alert alone says it", () => {
    const { rerender } = render(
      <TextNotKept kind="kept" label="Away" line="On server" act={{ label: "Load", onPress: vi.fn() }} />,
    );
    expect(screen.getByRole("status").getAttribute("aria-live")).toBeNull();
    rerender(
      <TextNotKept
        kind="kept"
        label="Away"
        line="On server"
        warn="Offline"
        act={{ label: "Load", onPress: vi.fn() }}
      />,
    );
    const block = screen.getByRole("status");
    expect(block.getAttribute("aria-live")).toBe("off");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["Offline"]);
    const load = screen.getByRole("button", { name: "Load" }) as HTMLButtonElement;
    expect(load.disabled).toBe(false);
    expect(load.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("lets the status speak again once the refusal is cleared and the load is under way", () => {
    const { rerender } = render(
      <TextNotKept
        kind="kept"
        label="Away"
        line="On server"
        warn="Offline"
        act={{ label: "Load", onPress: vi.fn() }}
      />,
    );
    rerender(
      <TextNotKept
        kind="kept"
        label="Away"
        line="On server"
        act={{ label: "Load", busy: true, onPress: vi.fn() }}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    const block = screen.getByRole("status");
    expect(block.getAttribute("aria-live")).toBeNull();
    expect(block.getAttribute("aria-busy")).toBe("true");
  });
});
