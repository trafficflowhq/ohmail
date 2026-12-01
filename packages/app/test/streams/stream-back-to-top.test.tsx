/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { StreamBackToTop } from "../../src/stream/StreamBackToTop.js";
import { TextProvider } from "../../src/text/index.js";
import { WORDS } from "./world.js";

afterEach(cleanup);

it("keeps Back to top out of the selected toolbar's hit area", () => {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
  render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <StreamBackToTop scroller={scroller} keysHere onPress={() => {}} lifted />
    </TextProvider>,
  );
  scroller.scrollTop = 300;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
});
