/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AgendaRow } from "../../src/calendar/Grids/AgendaRow.js";
import { AnswerSwitch } from "../../src/calendar/Event/AnswerSwitch.js";

afterEach(cleanup);

const answers = {
  value: null,
  options: ["Yes", "Maybe", "No"].map((label) => ({ label, value: label })),
};

describe("the invitation row's name", () => {
  it("keeps the answer group out of the row's own name", () => {
    render(
      <AgendaRow
        mark={{ kind: "calendar", tone: 243 }}
        title="Lunch"
        time=""
        second="Fri · Mila"
        open
        tail={<AnswerSwitch label="Answer" answers={answers} />}
      />,
    );
    expect(screen.getByRole("button", { name: "Lunch Fri · Mila" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Answer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
  });

  it("keeps the given label when the app names the row itself", () => {
    const { rerender } = render(
      <AgendaRow
        mark={{ kind: "calendar", tone: 243 }}
        title="Lunch"
        time=""
        second="Fri · Mila"
        open
        tail={<AnswerSwitch label="Answer" answers={answers} />}
      />,
    );
    rerender(
      <AgendaRow
        mark={{ kind: "calendar", tone: 243 }}
        title="Lunch"
        time=""
        second="Fri · Mila"
        open
        label="Lunch, awaiting reply"
        tail={<AnswerSwitch label="Answer" answers={answers} />}
      />,
    );
    expect(screen.getByRole("button", { name: "Lunch, awaiting reply" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lunch Fri · Mila" })).toBeNull();
  });
});
