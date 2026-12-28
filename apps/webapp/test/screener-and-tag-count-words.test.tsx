/** @vitest-environment jsdom */
import { act, fireEvent, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { message, mountMailFrame, unmountAll, waitFor } from "./_registered-mail-frame.js";

afterEach(() => {
  unmountAll();
  vi.unstubAllGlobals();
});

function waitingLetter() {
  const held = message("waiting", { folder: "ohmail/Screener" });
  return { ...held, from: { ...held.from, address: `held-${held.from.address}` } };
}

it("the tag and Waiting counts name what they count", async () => {
  const letters = [
    message("tagged", { labels: ["studio"] }),
    waitingLetter(),
  ];
  const at = letters[0]!.updatedAt;
  const { el } = await mountMailFrame("#/ohbox", letters, { more: [{
    type: "tag", op: "create", id: "studio", updatedAt: at,
    entity: { id: "studio", name: "Studio", hue: "moss", createdAt: at, updatedAt: at },
  }] });
  const view = within(el);
  const tags = view.getByRole("button", { name: "Tags" });
  if (tags.getAttribute("aria-expanded") === "false") fireEvent.click(tags);
  const tag = view.getByRole("button", { name: /^Studio/ });
  expect.soft(tag.textContent).toContain("1");
  expect.soft(tag.dataset.tip).toBe("Studio: 1 message");

  /* The Waiting queue derives after the first paint, on the host's idle callback (bounded at 500 ms): on a busy
     host it lands after the frame stands, so the count is read once it is there. */
  await waitFor(() => view.queryByRole("button", { name: /^Screener.*1/ }) !== null, "the Waiting count");
  const screener = view.getByRole("button", { name: /^Screener/ });
  fireEvent.click(screener);
  await waitFor(() => view.queryByRole("group", { name: "Screener sections" }) !== null, "Screener sections");
  const waiting = within(view.getByRole("group", { name: "Screener sections" })).getByRole("button", { name: /^Waiting/ });
  expect.soft(waiting.textContent).toContain("1");
  expect.soft(waiting.dataset.tip).toBe("1 first-time sender waiting");
  expect(screener.dataset.tip).toBe("1 first-time sender waiting");
});

it("the first open uses the Waiting queue already prepared over the Ohbox", async () => {
  const prepare = vi.fn((run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("requestIdleCallback", prepare);
  vi.stubGlobal("cancelIdleCallback", clearTimeout);
  const held = waitingLetter();
  const { el } = await mountMailFrame("#/ohbox", [held]);
  const view = within(el);
  await waitFor(() => view.queryByRole("button", { name: /^Screener.*1/ }) !== null, "the Waiting count before opening");
  expect(view.queryByRole("list", { name: "Screener" })).toBeNull();
  // Two quiet moments before the visit: one prepares the queue, one downloads the Screener's drawn parts.
  expect(prepare).toHaveBeenCalledTimes(2);

  const firstRows: string[] = [];
  const commits = new MutationObserver(() => {
    const queue = view.queryByRole("list", { name: "Screener" });
    if (queue && firstRows.length === 0) firstRows.push(...within(queue).getAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!).map((row) => row.textContent ?? ""));
  });
  commits.observe(el, { childList: true, subtree: true });
  try {
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: /^Screener.*1/ }));
    });
    expect(firstRows).toEqual([expect.stringContaining("Ben Kiln")]);
    const queue = view.getByRole("list", { name: "Screener" });
    expect(within(queue).getAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)).toHaveLength(1);
    expect(prepare, "the visit prepared something again").toHaveBeenCalledTimes(2);
  } finally {
    commits.disconnect();
  }
});
