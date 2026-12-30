/** @vitest-environment jsdom */
/**
 * The frame's word that letters are picked: only a bar that can let them go says so. A bar that takes the dock's place
 * for anything else, the actions under an open letter for one, leaves it as it is.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { useSelectionBar, useSelectionStanding } from "../../src/frame/commands.js";
import type { PlaceEntry } from "../../src/frame/contract.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(cleanup);

function List() {
  const [picked, pick] = useState(false);
  const [actions, show] = useState(false);
  useSelectionBar(picked, () => pick(false));
  useSelectionBar(actions);
  return (
    <div>
      <button type="button" onClick={() => pick(!picked)}>
        Pick
      </button>
      <button type="button" onClick={() => show(!actions)}>
        Actions
      </button>
    </div>
  );
}

function Reading() {
  return <p>{useSelectionStanding() ? "letters are picked" : "nothing is picked"}</p>;
}

it("says that letters are picked for their own bar alone, and ends with it", () => {
  const ohbox: PlaceEntry = {
    id: "ohbox",
    body: "ohbox",
    rail: { group: "main", icon: "ohbox", label: "title" },
    panes: { kind: "columns", List, Reading },
  };
  const { host } = fakeHost({ engine: NO_ENGINE, service: "self", scope: "acct-1", places: { ohbox } });
  render(
    <TextProvider
      locale="en"
      messages={{ ...FRAME_WORDS.en, ohbox: { title: "Ohbox" } }}
      timeZone="Europe/Zurich"
    >
      <Frame host={host} />
    </TextProvider>,
  );
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  expect(screen.getByText("nothing is picked")).toBeTruthy();
  press("Actions");
  expect(screen.getByText("nothing is picked")).toBeTruthy();
  press("Pick");
  expect(screen.getByText("letters are picked")).toBeTruthy();
  press("Pick");
  expect(screen.getByText("nothing is picked")).toBeTruthy();
});
