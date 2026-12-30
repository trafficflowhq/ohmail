/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AWAY_START,
  AWAY_STATE_PILES,
  AWAY_STATE_RULES as RULES,
  AwayPane,
  awayEdited,
  awayNews,
  awayPileChoices,
  awayStates,
  awayStep,
  awayUnsaved,
  type AwayEvent,
  type AwayModel,
  type AwayRow,
  type AwayState,
} from "../../../src/settings/away/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const seen = (words: string) => (document.body.textContent ?? "").includes(words);
const isOff = (el: HTMLElement) => (el as HTMLButtonElement).disabled;
const away = (key: string, lang: "en" | "de" = "en") => said(lang, "away", key);

const ROW: AwayRow = {
  enabled: false,
  body: "Back on Monday.",
  startsAt: null,
  endsAt: null,
  audience: "screened_in",
  throttle: "per_day",
  piles: ["INBOX"],
};
const run = (from: AwayState, ...events: AwayEvent[]) => events.reduce((s, e) => awayStep(s, e, RULES), from);
const loaded = run(AWAY_START, { kind: "loaded", row: ROW, refused: null });
const NOW = Date.parse("2026-11-16T09:00:00Z");
const STATES = awayStates({ body: "Back on Monday.", date: "Fri 20 Nov 2026", host: "the laptop" });

describe("the responder's rules, as the shipped pane holds them", () => {
  it("a press on the switch is an edit: nothing is written, and the stored responder stays off", () => {
    const pressed = run(loaded, { kind: "edit", patch: { enabled: true } });
    expect(pressed.pending).toBe(false);
    expect(pressed.saved?.enabled).toBe(false);
    expect(awayUnsaved(pressed.draft!, pressed.saved!, RULES)).toBe(true);
  });

  it("refuses at Save, before any write, a responder turned on with no message or an end date gone", () => {
    const empty = run(
      loaded,
      { kind: "edit", patch: { enabled: true, body: "  " } },
      { kind: "save", now: NOW },
    );
    expect(empty).toMatchObject({ pending: false, outcome: { kind: "incomplete" } });
    const gone = run(
      loaded,
      { kind: "edit", patch: { enabled: true, endsAt: "2026-11-15T22:59:59Z" } },
      { kind: "save", now: NOW },
    );
    expect(gone).toMatchObject({ pending: false, outcome: { kind: "expired" } });
  });

  it("says Saved for a write here, and not saved here for a change that travelled", () => {
    const on = { ...ROW, enabled: true };
    const asking = run(loaded, { kind: "edit", patch: { enabled: true } }, { kind: "save", now: NOW });
    expect(asking).toMatchObject({ pending: true, sending: on });
    expect(run(asking, { kind: "echoed", row: on, travelled: false }).outcome).toEqual({ kind: "saved" });
    const travelled = run(asking, { kind: "echoed", row: ROW, travelled: true });
    expect(travelled).toMatchObject({ outcome: { kind: "asked" }, saved: ROW, waiting: on, draft: on });
    expect(awayEdited(travelled, RULES)).toBe(false);
  });

  it("keeps what was asked for while it waits, whatever else is read, and takes a discard back to it", () => {
    const on = { ...ROW, enabled: true };
    const waiting = run(AWAY_START, { kind: "loaded", row: ROW, refused: null, waits: true, asked: on });
    expect(waiting).toMatchObject({ outcome: { kind: "asked" }, saved: ROW, waiting: on, draft: on });
    const other = { ...ROW, throttle: "per_week" as const };
    const moved = run(waiting, { kind: "heard", row: other, refused: null, waits: true, asked: on });
    expect(moved).toMatchObject({ outcome: { kind: "asked" }, saved: other, waiting: on, draft: on });
    const typed = run(moved, { kind: "edit", patch: { body: "Mine." } });
    expect(awayEdited(typed, RULES)).toBe(true);
    expect(run(typed, { kind: "heard", row: ROW, refused: null, waits: true, asked: on }).draft?.body).toBe(
      "Mine.",
    );
    expect(run(typed, { kind: "discard" })).toMatchObject({ outcome: { kind: "asked" }, draft: on });
    expect(run(moved, { kind: "heard", row: on, refused: null, waits: false, asked: null })).toMatchObject({
      outcome: { kind: "applied" },
      saved: on,
      waiting: null,
      draft: on,
    });
  });

  it("keeps the refused words as an edit, and says nothing waits any more", () => {
    const on = { ...ROW, enabled: true };
    const by = { holder: "the laptop", refusal: "other" as const };
    const refused = run(
      AWAY_START,
      { kind: "loaded", row: ROW, refused: null, waits: true, asked: on },
      { kind: "heard", row: ROW, refused: by, waits: false, asked: null },
    );
    expect(refused).toMatchObject({ outcome: { kind: "refused", by }, saved: ROW, waiting: null, draft: on });
    expect(awayEdited(refused, RULES)).toBe(true);
  });

  it("hears a request another device made, its answer, and no second time what it stands on", () => {
    const on = { ...ROW, enabled: true };
    const asked = { row: ROW, refused: null, waits: true, asked: on };
    expect(awayNews(loaded, { row: ROW, refused: null, waits: null, asked: null })).toBe(false);
    expect(awayNews(loaded, { row: { ...ROW, body: "Other." }, refused: null })).toBe(true);
    expect(awayNews(loaded, asked)).toBe(true);
    const waiting = run(loaded, { kind: "heard", ...asked });
    expect(waiting).toMatchObject({ outcome: { kind: "asked" }, waiting: on, draft: on });
    expect(awayNews(waiting, asked)).toBe(false);
    expect(awayNews(waiting, { ...asked, waits: false, asked: null })).toBe(true);
  });

  it("keeps a typed message when the write is refused, and says the stored responder", () => {
    const refused = run(
      loaded,
      { kind: "edit", patch: { enabled: true, body: "Away until the 20th." } },
      { kind: "save", now: NOW },
      { kind: "refusedWrite" },
    );
    expect(refused.draft?.body).toBe("Away until the 20th.");
    expect(refused).toMatchObject({ pending: false, outcome: { kind: "failed" }, saved: ROW });
  });

  it("tells the request applied from a row another install changed, and keeps an edit made meanwhile", () => {
    const on = { ...ROW, enabled: true };
    const travelled = run(
      loaded,
      { kind: "edit", patch: { enabled: true } },
      { kind: "save", now: NOW },
      { kind: "echoed", row: ROW, travelled: true },
    );
    expect(run(travelled, { kind: "heard", row: on, refused: null })).toMatchObject({
      outcome: { kind: "applied" },
      draft: on,
    });
    const other = { ...ROW, throttle: "per_week" as const };
    expect(run(travelled, { kind: "heard", row: other, refused: null }).outcome).toEqual({
      kind: "changedElsewhere",
    });
    const editing = run(
      travelled,
      { kind: "edit", patch: { body: "Mine." } },
      { kind: "heard", row: on, refused: null },
    );
    expect(editing.draft?.body).toBe("Mine.");
    expect(editing.saved).toEqual(on);
  });

  it("shows what was asked for as applied where the server says so and does not know the row", () => {
    const on = { ...ROW, enabled: true, body: "Back on Tuesday." };
    const at = "2026-11-10T08:00:00.000Z";
    const travelled = run(
      run(AWAY_START, { kind: "loaded", row: ROW, at, refused: null }),
      { kind: "edit", patch: { enabled: true, body: "Back on Tuesday." } },
      { kind: "save", now: NOW },
      { kind: "echoed", row: ROW, at, waits: true, travelled: true },
    );
    const answer = { row: ROW, at, refused: null, waits: false };
    expect(awayNews(travelled, answer)).toBe(true);
    expect(run(travelled, { kind: "heard", ...answer })).toMatchObject({
      outcome: { kind: "applied" },
      saved: on,
      draft: on,
      travels: false,
    });
    // CONTROL: the row's instant moved, so the server says what is in force.
    expect(run(travelled, { kind: "heard", ...answer, at: "2026-11-16T09:01:00.000Z" })).toMatchObject({
      outcome: { kind: "changedElsewhere" },
      saved: ROW,
      draft: ROW,
    });
  });

  it("takes a change nobody answered and nobody speaks of any more back to an unsaved edit", () => {
    const on = { ...ROW, enabled: true };
    const waiting = run(AWAY_START, {
      kind: "loaded",
      row: ROW,
      at: null,
      refused: null,
      waits: true,
      asked: on,
    });
    const silent = { row: ROW, at: null, refused: null, waits: null, asked: null };
    expect(awayNews(waiting, silent)).toBe(true);
    const lapsed = run(waiting, { kind: "heard", ...silent });
    expect(lapsed).toMatchObject({ waiting: null, travels: false, saved: ROW, draft: on, outcome: null });
    expect(awayEdited(lapsed, RULES)).toBe(true);
    expect(awayNews(lapsed, silent)).toBe(false);
    // CONTROL: a server that never says how a change stands is waited for until the row's instant moves.
    const older = run(
      loaded,
      { kind: "edit", patch: { enabled: true } },
      { kind: "save", now: NOW },
      { kind: "echoed", row: ROW, at: null, travelled: true },
    );
    expect(awayNews(older, silent)).toBe(false);
    expect(awayNews(older, { ...silent, row: on, at: "2026-11-16T09:01:00.000Z" })).toBe(true);
  });

  it("does not call a change applied that the server no longer speaks of, even where the row says the same", () => {
    const on = { ...ROW, enabled: true };
    const waiting = run(AWAY_START, { kind: "loaded", row: ROW, refused: null, waits: true, asked: on });
    const lapsed = run(waiting, { kind: "heard", row: on, refused: null, waits: null });
    expect(lapsed).toMatchObject({ outcome: null, travels: false, saved: on, draft: on });
  });

  it("keeps the polling's change the same object while the server repeats it", () => {
    const on = { ...ROW, enabled: true };
    const waiting = run(AWAY_START, { kind: "loaded", row: ROW, refused: null, waits: true, asked: on });
    const again = run(waiting, {
      kind: "heard",
      row: { ...ROW, body: "Other." },
      refused: null,
      waits: true,
      asked: { ...on },
    });
    expect(again.saved?.body).toBe("Other.");
    expect(again.asked).toBe(waiting.asked);
  });

  it("says again that the change waits once an edit is taken back", () => {
    const on = { ...ROW, enabled: true };
    const waiting = run(loaded, { kind: "heard", row: on, refused: null, waits: true, asked: ROW });
    const typed = run(waiting, { kind: "edit", patch: { body: "Mine." } });
    expect(typed.outcome).toBeNull();
    expect(run(typed, { kind: "edit", patch: { body: ROW.body } }).outcome).toEqual({ kind: "asked" });
  });

  it("measures an answer by the change that travels, not by a later save that failed", () => {
    const on = { ...ROW, enabled: true };
    const failed = run(
      AWAY_START,
      { kind: "loaded", row: ROW, refused: null, waits: true, asked: on },
      { kind: "edit", patch: { body: "Later words." } },
      { kind: "save", now: NOW },
      { kind: "refusedWrite" },
    );
    expect(failed).toMatchObject({ outcome: { kind: "failed" }, travels: true, waiting: on });
    expect(run(failed, { kind: "heard", row: on, refused: null, waits: false })).toMatchObject({
      outcome: { kind: "applied" },
      saved: on,
      draft: { body: "Later words." },
    });
  });

  it("says a refusal the save's own answer already carries", () => {
    const by = { holder: "the laptop", refusal: "other" as const };
    const refused = run(
      loaded,
      { kind: "edit", patch: { enabled: true } },
      { kind: "save", now: NOW },
      { kind: "echoed", row: ROW, waits: false, refused: by, travelled: true },
    );
    expect(refused).toMatchObject({ outcome: { kind: "refused", by }, travels: false, pending: false });
    expect(refused.draft?.enabled).toBe(true);
  });

  it("says the holder's refusal, read at load or while the change travels", () => {
    const by = { holder: "the laptop", refusal: "other" as const };
    expect(run(AWAY_START, { kind: "loaded", row: ROW, refused: by }).outcome).toEqual({
      kind: "refused",
      by,
    });
    expect(run(loaded, { kind: "heard", row: null, refused: by }).outcome).toEqual({ kind: "refused", by });
  });

  it("drops the Screener when the audience narrows to the people let in", () => {
    const everyone = run(loaded, {
      kind: "edit",
      patch: { audience: "everyone", piles: ["INBOX", "ohmail/Screener"] },
    });
    expect(everyone.draft?.piles).toEqual(["INBOX", "ohmail/Screener"]);
    expect(run(everyone, { kind: "edit", patch: { audience: "screened_in" } }).draft?.piles).toEqual([
      "INBOX",
    ]);
  });

  it("takes a discard back to the stored row", () => {
    expect(run(loaded, { kind: "edit", patch: { body: "x" } }, { kind: "discard" }).draft).toEqual(ROW);
  });
});

describe("the piles the control offers", () => {
  it("answers the Screener only with everyone, and the Ohbox always while it is answered", () => {
    const narrow = awayPileChoices(AWAY_STATE_PILES, { ...ROW, piles: ["INBOX", "ohmail/Screener"] }, RULES);
    expect(narrow.find((c) => c.word === "screener")).toMatchObject({ on: false, audienceLocked: true });
    expect(narrow.find((c) => c.word === "ohbox")).toMatchObject({ on: true, fixed: true });
    const wide = awayPileChoices(
      AWAY_STATE_PILES,
      { ...ROW, audience: "everyone", piles: ["INBOX", "ohmail/Screener"] },
      RULES,
    );
    expect(wide.find((c) => c.word === "screener")).toMatchObject({ on: true, audienceLocked: false });
  });
});

describe("the Away pane", () => {
  const model = (more: Partial<AwayModel>): AwayModel => ({ ...STATES.rest.model, ...more });

  it("shows the change that waits for its answer, and beneath the switch what is in force until then", () => {
    drawn(<AwayPane model={STATES.asked.model} rules={RULES} />);
    expect(screen.getByRole("switch", { name: away("title") }).getAttribute("aria-checked")).toBe("true");
    expect(seen(away("asked"))).toBe(true);
    expect(seen(away("off"))).toBe(true);
    expect(seen(away("unsavedStillOff"))).toBe(false);
  });

  it("never says replies are off while Off still waits and something else is typed", () => {
    const { state } = STATES.asked.model;
    const off = { ...state.waiting!, enabled: false };
    const typing = {
      ...state,
      saved: state.waiting,
      waiting: off,
      asked: off,
      draft: { ...off, body: "One more word." },
      outcome: null,
    };
    drawn(<AwayPane model={model({ state: typing })} rules={RULES} />);
    expect(seen(away("on"))).toBe(true);
    expect(seen(away("unsavedWaiting"))).toBe(true);
    expect(seen(away("unsavedStillOff"))).toBe(false);
    expect(seen(away("off"))).toBe(false);
  });

  it("edits on a press of the switch, never saves, and says the stored responder is off until Save", () => {
    const edit = vi.fn();
    const save = vi.fn();
    drawn(<AwayPane model={model({ edit, save })} rules={RULES} />);
    fireEvent.click(screen.getByRole("switch", { name: away("title") }));
    expect(edit.mock.calls).toEqual([[{ enabled: true }]]);
    expect(save).not.toHaveBeenCalled();
    cleanup();
    drawn(<AwayPane model={STATES.unsavedoff.model} rules={RULES} />);
    expect(seen(away("off"))).toBe(true);
    expect(seen(away("unsavedStillOff"))).toBe(true);
    expect(seen(said("en", "settings", "notSaved"))).toBe(true);
  });

  it("opens and closes the current reply-pile explanation without moving focus", () => {
    const edit = vi.fn();
    drawn(<AwayPane model={model({ edit })} rules={RULES} />);
    const trigger = screen.getByRole("button", { name: away("never") });
    const hint = trigger.closest(".away-piles-hint");
    expect(hint).not.toBeNull();
    const explanation = Array.from(hint!.children).find((node) => node.tagName === "SPAN");
    expect(explanation?.textContent).toBe(away("never"));
    expect(explanation?.hasAttribute("hidden")).toBe(true);

    act(() => trigger.focus());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(explanation?.hasAttribute("hidden")).toBe(false);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(explanation?.hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(edit).not.toHaveBeenCalled();
  });

  it("asks before a held leave drops the edit", () => {
    const discard = vi.fn();
    const keep = vi.fn();
    drawn(<AwayPane model={{ ...STATES.leave.model, discard, keep }} rules={RULES} />);
    expect(seen(away("leaveAsk"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: away("leaveKeep") }));
    fireEvent.click(screen.getByRole("button", { name: away("leaveDiscard") }));
    expect(keep).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it("says a refused save by the responder that is stored", () => {
    drawn(<AwayPane model={STATES.failedon.model} rules={RULES} />);
    expect(seen(away("failedStillOn"))).toBe(true);
    cleanup();
    drawn(<AwayPane model={STATES.failedoff.model} rules={RULES} />);
    expect(seen(away("failedStillOff"))).toBe(true);
  });

  it("holds the Screener's pile unless everyone gets a reply, and the Ohbox's while it is answered", () => {
    drawn(<AwayPane model={STATES.rest.model} rules={RULES} />);
    expect(isOff(screen.getByRole("button", { name: away("pileScreener") }))).toBe(true);
    expect(isOff(screen.getByRole("button", { name: away("pileOhbox") }))).toBe(true);
    expect(isOff(screen.getByRole("button", { name: away("pileReads") }))).toBe(false);
  });

  it("adds a pile in the engine's order with a press", () => {
    const edit = vi.fn();
    drawn(<AwayPane model={model({ edit })} rules={RULES} />);
    fireEvent.click(screen.getByRole("button", { name: away("pileReceipts") }));
    expect(edit.mock.calls).toEqual([[{ piles: ["INBOX", "ohmail/Receipts"] }]]);
  });

  it("says nothing but that the row could not be read", () => {
    drawn(<AwayPane model={STATES.unread.model} rules={RULES} />);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(seen(away("unreachable"))).toBe(true);
  });

  it("says where the replies leave from where it is not the service", () => {
    drawn(<AwayPane model={STATES.local.model} rules={RULES} />);
    expect(seen(away("localNote"))).toBe(true);
    cleanup();
    drawn(<AwayPane model={STATES.host.model} rules={RULES} />);
    expect(seen(away("hostNote").replace("{host}", "the laptop"))).toBe(true);
    cleanup();
    drawn(<AwayPane model={STATES.rest.model} rules={RULES} />);
    expect(seen(away("localNote"))).toBe(false);
  });

  it("opens the date picker at its slot, clears a date, and takes a rate from the menu", () => {
    const edit = vi.fn();
    const pickEnd = vi.fn();
    drawn(<AwayPane model={{ ...STATES.past.model, edit, pickEnd }} rules={RULES} />);
    expect(seen(away("untilPast").replace("{date}", "Fri 20 Nov 2026"))).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: `${STATES.past.model.endsSaid.draft} · ${away("untilPick")}` }),
    );
    expect(pickEnd).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: away("untilClear") }));
    fireEvent.click(
      screen.getByRole("button", {
        name: `${away(STATES.past.model.state.draft!.throttle)} · ${away("throttleLabel")}`,
      }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: away("per_week") }));
    expect(edit.mock.calls).toEqual([[{ endsAt: null }], [{ throttle: "per_week" }]]);
  });

  it("reads German where the catalogue is German", () => {
    drawn(<AwayPane model={STATES.unsavedon.model} rules={RULES} />, "de");
    expect(seen(away("unsavedStillOn", "de"))).toBe(true);
    expect(screen.getByRole("switch", { name: away("title", "de") })).toBeTruthy();
  });
});
