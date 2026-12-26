/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActionEdit as NeedsActionEdit,
  ActionSettings as NeedsActionView,
} from "@ohmail/app-logic/action";
import { NeedsActionSheet } from "../../../src/settings/needs-action/index.js";
import type { ScreenerNeedsAction } from "../../../src/settings/screener/index.js";
import { drawn, said } from "./words.js";

/*
 * SETTINGS › NEEDS ACTION, the typed sender's field: while a save runs the person may keep typing. When the
 * save answers, the field clears only if nothing new was typed; a next sender typed meanwhile stays.
 */

afterEach(cleanup);

const settle = () => act(async () => {});
const words = (key: string) => said("en", "settingsScreener", `needsAction.${key}`);

/** The server's answer is held in hand: one change at a time, released by the case. */
function server() {
  const view: NeedsActionView = {
    on: true,
    aiEnabled: true,
    aiUnavailable: null,
    excluded: [],
    recent: [],
  };
  const edits: NeedsActionEdit[] = [];
  let release: (next: NeedsActionView) => void = () => {};
  const answer = new Promise<NeedsActionView>((resolve) => {
    release = resolve;
  });
  const change = vi.fn((edit: NeedsActionEdit) => {
    edits.push(edit);
    return answer;
  });
  const read = vi.fn(async () => view);
  const needsAction: ScreenerNeedsAction = { metered: true, read, change };
  return {
    needsAction,
    edits,
    release: (next: Partial<NeedsActionView>) => release({ ...view, ...next }),
  };
}

const field = () => screen.getByLabelText(words("add")) as HTMLInputElement;

describe("Settings › Needs action, the field while a save runs", () => {
  it("keeps the next sender typed while the previous one is saved", async () => {
    const { needsAction, edits, release } = server();
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();

    fireEvent.change(field(), { target: { value: " one.example " } });
    fireEvent.click(screen.getByRole("button", { name: words("addAction") }));
    await settle();
    expect(edits).toEqual([{ kind: "exclude", value: "one.example" }]);

    fireEvent.change(field(), { target: { value: "two.example" } });
    await act(async () => {
      release({ excluded: [{ value: "one.example", learned: false }] });
    });

    expect(field().value).toBe("two.example");
    expect(edits).toHaveLength(1);
  });

  it("clears the padded field once its save succeeds and nothing else was typed", async () => {
    const { needsAction, edits, release } = server();
    drawn(<NeedsActionSheet needsAction={needsAction} />);
    await settle();

    fireEvent.change(field(), { target: { value: " one.example " } });
    fireEvent.click(screen.getByRole("button", { name: words("addAction") }));
    await settle();
    expect(edits).toEqual([{ kind: "exclude", value: "one.example" }]);

    await act(async () => {
      release({});
    });
    expect(field().value).toBe("");
  });
});
