/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { O, id } from "../../../packages/app/test/mailboxes/connect/support.js";
import { mountStage, stageRow } from "./_first-run-stage.js";

afterEach(cleanup);

it("asks afresh when a mailbox refresh changes the only mailbox in an unnamed setup", async () => {
  const held = (mailboxId: string, name: string) =>
    stageRow({
      id: id(mailboxId),
      organizedBy: { kind: "local", name, since: null },
      organizerState: "held",
    });
  const stage = await mountStage({ rows: [held("mb-a", "First computer")] });
  const here = () => screen.getByRole("radio", { name: new RegExp(`^${O.elsewhereChoiceHere}`) });
  await act(async () => {
    fireEvent.click(here());
  });
  await stage.move([held("mb-a", "First computer")]);
  expect(here().getAttribute("aria-checked")).toBe("true");

  await stage.move([held("mb-b", "Second computer")]);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Second computer");
  expect(screen.queryAllByRole("radio", { checked: true })).toHaveLength(0);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: new RegExp(`^${O.continue}`) }).disabled).toBe(true);
});
