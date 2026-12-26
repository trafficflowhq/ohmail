/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { COMMIT_MS } from "@ohmail/app-logic/screener/screener-state";
import { afterEach, describe, expect, it } from "vitest";
import {
  clickUnsubscribe, mountUnsubscribe, unmountUnsubscribe, unsubscribeActions, unsubscribeQuestion,
} from "./_screener-unsubscribe-scope.js";
import screener from "../../../packages/app/messages/screener.en.json";
import { screenerReport } from "./fixtures/live-screener.js";
import { tick } from "./fixtures/live-walk-shell.js";

const list = "post@lists.example";
const barScope = `${screener.screener.barScopeSender} · ${screener.screener.barScopeAria}`;
const notice = "Screen out and Spam are the exception here: they set aside only the messages that claim to be PostFinance, and make no rule.";

afterEach(unmountUnsubscribe);

describe("the unsubscribe coupling is disclosed BEFORE it runs", () => {
  it("a list the person let in: Screen out commits with no disclosure, and the foot says it makes no rule", async () => {
    const { shell, writes } = await mountUnsubscribe([list], { claimsOnly: true });
    expect(within(shell).getByText(notice)).toBeTruthy();
    await clickUnsubscribe(unsubscribeActions(shell).getByRole("button", { name: "Screen out" }));
    expect(unsubscribeQuestion()).toBeNull();
    expect(screenerReport()).toContain("without a rule");
    await tick(COMMIT_MS + 1);
    expect(writes).toEqual([{
      path: "/api/screener/1",
      body: { decision: "no", dest: "ohmail/Screened", scope: "sender", applyRetro: false },
    }]);
  });

  it("CONTROL: a list the store says no claims-only press for opens the disclosure, and the foot promises the rule alone", async () => {
    const { shell, writes } = await mountUnsubscribe([list], { claimsOnly: false });
    expect(within(shell).queryByText(notice)).toBeNull();
    await clickUnsubscribe(unsubscribeActions(shell).getByRole("button", { name: "Screen out" }));
    expect(unsubscribeQuestion()).not.toBeNull();
    expect(unsubscribeQuestion()!.textContent).toContain("is final.");
    await tick(COMMIT_MS + 1);
    expect(writes).toEqual([]);
  });

  it("a whole domain asks the pressed sender, never the suspected one beside it", async () => {
    const { shell, writes } = await mountUnsubscribe([list, "alerts@lists.example"], undefined, ["alerts@lists.example"]);
    await clickUnsubscribe(within(shell).getByRole("button", { name: barScope }));
    await clickUnsubscribe(within(document.body).getByRole("menuitemradio", { name: /^Whole domain/ }));
    await clickUnsubscribe(unsubscribeActions(shell).getByRole("button", { name: "Screen out" }));
    const question = within(unsubscribeQuestion()!);
    await clickUnsubscribe(question.getByRole("button", { name: "Screen out and unsubscribe" }));
    await tick(COMMIT_MS + 1);
    expect(writes.map(({ body }) => body.unsubscribeIds)).toEqual([["1"]]);
  });

  it("an answer of Spam that waited for a word: Spam commits, and no request goes to the sender", async () => {
    const { shell, writes } = await mountUnsubscribe([list], undefined, [list]);
    await clickUnsubscribe(unsubscribeActions(shell).getByRole("button", { name: /^Spam\b/ }));
    expect(unsubscribeQuestion()).toBeNull();
    await tick(COMMIT_MS + 1);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toMatchObject({ decision: "no", dest: "ohmail/Quarantine" });
    expect(writes[0]!.body.unsubscribeIds ?? []).toEqual([]);
  });
});
