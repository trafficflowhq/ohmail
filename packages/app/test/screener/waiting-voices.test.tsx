/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ScreenerState } from "@ohmail/app-logic/screener";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * THE OPEN CONVERSATION, HEARD WHOLE: a screen reader that walks into the reading column must be told every name the
 * thread carries, in the column's own name and in the name of the feed of held letters.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const reading = () => screen.getByRole("region", { name: "Reading" });

const plansRow = (members: ScreenerState["waiting"]) =>
  sender("lena", "Lena Hart", {
    conversation: {
      key: "thread:plans",
      threadId: "plans",
      subject: "Plans",
      members,
      letters: { lena: ["lena-1"], marco: ["marco-1"] },
    },
  });

it("names every participant of the open conversation, in the column and in the feed", () => {
  const lena = sender("lena", "Lena Hart");
  const marco = sender("marco", "Marco Pine");
  mountPlace(modelOf(asked, { waiting: [plansRow([lena, marco])], waitingCount: 1 }));
  const everyName = "Lena Hart, Marco Pine";
  const region = within(reading()).getByRole("region", { name: everyName });
  expect(within(region).getByRole("feed", { name: everyName })).toBeTruthy();
});

it("names the one person of a card that is no conversation", () => {
  mountPlace(modelOf(asked, { waiting: [sender("lena", "Lena Hart")], waitingCount: 1 }));
  const only = "Lena Hart";
  const region = within(reading()).getByRole("region", { name: only });
  expect(within(region).getByRole("feed", { name: only })).toBeTruthy();
});
