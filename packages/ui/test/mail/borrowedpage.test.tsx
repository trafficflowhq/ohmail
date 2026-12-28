/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextNotKept } from "../../src/mail/index.js";

afterEach(cleanup);

describe("the load act names the fine line as its description", () => {
  it("the Load it now button is described by the fine sentence, once it has arrived", async () => {
    const [onLoad, onStorage] = [vi.fn(), vi.fn()];
    render(
      <TextNotKept
        kind="kept"
        label="Text on your mail server"
        line="Your storage is full, so Cloud does not keep this letter's text."
        act={{ label: "Load it now", onPress: onLoad }}
        more={{ label: "Storage", onPress: onStorage }}
        fine="It loads for this view only and is not stored."
      />,
    );
    const act = await waitFor(() =>
      screen.findByRole("button", {
        name: "Load it now",
        description: "It loads for this view only and is not stored.",
      }),
    );
    expect(act).toBeTruthy();
    const block = screen.getByRole("status");
    expect(within(block).getByRole("button", { name: "Load it now" })).toBe(act);
    const storage = within(block).getByRole("button", { name: "Storage" });
    expect(storage.getAttribute("aria-describedby")).toBeNull();
  });

  it("without the fine sentence the Load it now button carries no description", async () => {
    const { rerender } = render(
      <TextNotKept
        kind="kept"
        label="Text on your mail server"
        line="Your storage is full, so Cloud does not keep this letter's text."
        act={{ label: "Load it now" }}
        more={{ label: "Storage" }}
        fine="It loads for this view only and is not stored."
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Load it now",
          description: "It loads for this view only and is not stored.",
        }),
      ).toBeTruthy(),
    );
    rerender(
      <TextNotKept
        kind="kept"
        label="Text on your mail server"
        line="Your storage is full, so Cloud does not keep this letter's text."
        act={{ label: "Load it now" }}
        more={{ label: "Storage" }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Load it now" }).getAttribute("aria-describedby")).toBeNull(),
    );
  });
});
