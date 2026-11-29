/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { O } from "../../../packages/app/test/mailboxes/connect/support.js";
import { mountStage, stageRow } from "./_first-run-stage.js";

/**
 * "MY MAILBOXES." SAYS EACH MAILBOX'S STATE AS A PERSON MEANS IT. A mailbox the server reads but nobody has agreed
 * to organize yet is a new connection, not a reader: "Reader" belongs to a mailbox another computer organizes,
 * which this one only reads. A freshly connected mailbox showed "Reader" on the setup screen where its owner had
 * just connected it to be organized.
 */

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const NOTHING_YET = { ai: "unset" as const };

async function mailboxStep(rows: ReturnType<typeof stageRow>[]) {
  const st = await mountStage({ rows, door: "local", verbs: NOTHING_YET });
  const title = O.myMailboxes.replace(/\.$/, "");
  if (st.heading() !== title) await st.press(O.back);
  expect(st.heading()).toBe(title);
  return st;
}

describe("the first run's list of mailboxes", () => {
  it("a mailbox connected a moment ago reads Connected, not Reader", async () => {
    const st = await mailboxStep([stageRow()]);
    expect(st.el.textContent).toContain(O.connectedTag);
    expect(st.el.textContent, "a new mailbox was called a reader").not.toContain(O.readerTag);
  });

  it("CONTROL: a mailbox another computer organizes still reads Reader", async () => {
    const st = await mailboxStep([
      stageRow({ organizedBy: { kind: "local", name: "Studio desk", since: "2026-10-01T08:00:00Z" }, organizerState: "held" }),
    ]);
    expect(st.el.textContent).toContain(O.readerTag);
  });
});
