/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lazyView } from "../../src/frame/lazy-view.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/app-logic/session/report-events", () => ({ reportError: () => {} }));

/*
 * A PART OF THE APP THAT DID NOT LOAD IN A TUNNEL. Its error stayed on screen after the line was back, until somebody
 * pressed Try again. It asks again by itself with the line, once for each return.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const back = () => act(async () => void window.dispatchEvent(new Event("online")));

it("comes up by itself when the line is back, and asks once for each return", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let line = false;
  const load = vi.fn(async () => {
    if (!line) throw new TypeError("Failed to fetch dynamically imported module");
    return { default: () => <p>the answer you were writing</p> };
  });
  const View = lazyView(load);
  render(<View />);
  await screen.findByText("loadFailed");
  expect(load).toHaveBeenCalledTimes(1);

  screen.getByRole("button").focus();
  await back();
  expect(load).toHaveBeenCalledTimes(2);
  // Still no code: the failure stands as it was, with the keyboard on its button.
  screen.getByText("loadFailed");
  expect(document.activeElement).toBe(screen.getByRole("button"));

  line = true;
  await back();
  await screen.findByText("the answer you were writing");
  expect(load).toHaveBeenCalledTimes(3);
  await back();
  expect(load).toHaveBeenCalledTimes(3);
});
