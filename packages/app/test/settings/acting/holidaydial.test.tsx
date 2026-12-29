/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AWAY_STATE_RULES as RULES, AwayPane, awayStates } from "../../../src/settings/away/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const away = (key: string) => said("en", "away", key);
const STATES = awayStates({ body: "Back on Monday.", date: "Fri 20 Nov 2026", host: "the laptop" });
const dateSlot = () => screen.getByRole("button", { name: new RegExp(away("untilPick")) });

describe("the date slot tells what it opens", () => {
  it("names the calendar a dialog, and passes its own button when pressed", () => {
    const pickEnd = vi.fn();
    drawn(<AwayPane model={{ ...STATES.rest.model, pickEnd }} rules={RULES} />);
    const slot = dateSlot();
    expect(slot.getAttribute("aria-haspopup")).toBe("dialog");
    expect(slot.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(slot);
    expect(pickEnd).toHaveBeenCalledTimes(1);
    expect(pickEnd.mock.calls[0][0]).toBe(slot);
  });

  it("follows endOpen, and leaves the rate's menu a menu", () => {
    const pane = drawn(<AwayPane model={STATES.rest.model} rules={RULES} endOpen />);
    const slot = dateSlot();
    expect(slot.getAttribute("aria-expanded")).toBe("true");
    pane.rerender(<AwayPane model={STATES.rest.model} rules={RULES} endOpen={false} />);
    expect(slot.getAttribute("aria-expanded")).toBe("false");

    const rate = screen.getByRole("button", {
      name: `${away(STATES.rest.model.state.draft!.throttle)} · ${away("throttleLabel")}`,
    });
    expect(rate.getAttribute("aria-haspopup")).toBe("menu");
    expect(rate.getAttribute("aria-expanded")).toBe("false");
    cleanup();
  });
});
