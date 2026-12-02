/** @vitest-environment jsdom */
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { resetDecisionAskedForTests } from "@ohmail/app-logic/mailboxes/first-run/decision-asked";
import { WRITE_TIMEOUT_MS } from "@ohmail/app-logic/mailboxes/first-run/use-writes";
import { O } from "../../../packages/app/test/mailboxes/connect/support.js";
import { stageRow, mountStage } from "./_first-run-stage.js";

const ONE = stageRow({ id: "mb-1" as MailboxId, address: "one@example.invalid" });
const TWO = stageRow({ id: "mb-2" as MailboxId, address: "two@example.invalid" });
const THREE = stageRow({ id: "mb-3" as MailboxId, address: "three@example.invalid" });
/** One another install organizes: its own question, never the shared press. */
const HELD = stageRow({
  id: "mb-9" as MailboxId,
  address: "held@example.invalid",
  organizedBy: { kind: "desktop", name: "Studio", since: null },
  organizerState: "held",
});
const WINDOW = { dormancyDays: 365, scope: "window" };
const JOIN = { screening: WINDOW, intent: "join" };

beforeEach(resetDecisionAskedForTests);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

/** Every organize call the stage made, in order. */
function recorded() {
  const calls: { id: string; body: unknown }[] = [];
  const organize = async (id: string, body: unknown): Promise<string> => {
    calls.push({ id, body });
    return "stored";
  };
  return { calls, organize };
}

describe("first setup's shared agreement in the web app", () => {
  it("names three connected mailboxes and organizes all three after one Agree", async () => {
    const rows = [
      stageRow({ id: "mb-1" as MailboxId, address: "one@example.invalid" }),
      stageRow({ id: "mb-2" as MailboxId, address: "two@example.invalid" }),
      stageRow({ id: "mb-3" as MailboxId, address: "three@example.invalid" }),
    ];
    const organized: { id: string; body: unknown }[] = [];
    const stage = await mountStage({
      rows,
      at: "#/first-run?mailbox=mb-2",
      verbs: {
        countDecision: async (mailboxId) => ({
          letters: Number(mailboxId.slice(-1)) * 10,
          senders: 1,
          total: Number(mailboxId.slice(-1)) * 10,
          complete: true,
          mirrored: true,
        }),
        organize: async (mailboxId, body) => {
          organized.push({ id: mailboxId, body });
          return "stored";
        },
      },
    });
    expect(stage.el.textContent).toContain("one@example.invalid");
    expect(stage.el.textContent).toContain("two@example.invalid");
    expect(stage.el.textContent).toContain("three@example.invalid");
    expect(stage.el.textContent).toContain("10 messages");
    expect(stage.el.textContent).toContain("20 messages");
    expect(stage.el.textContent).toContain("30 messages");
    await stage.press("Agree and start organizing");
    expect(organized).toEqual([
      { id: "mb-1", body: { screening: { dormancyDays: 365, scope: "window" }, intent: "join", screenBacklog: true } },
      { id: "mb-2", body: { screening: { dormancyDays: 365, scope: "window" }, intent: "join", screenBacklog: true } },
      { id: "mb-3", body: { screening: { dormancyDays: 365, scope: "window" }, intent: "join", screenBacklog: true } },
    ]);
    stage.unmount();
  });

  it("a takeover is sent for the chosen mailbox alone, and the run then asks about the others on one screen", async () => {
    const { calls, organize } = recorded();
    const stage = await mountStage({ rows: [HELD, ONE, TWO], at: "#/first-run?mailbox=mb-9", verbs: { organize } });
    await stage.pick(O.elsewhereChoiceHere);
    await stage.press(O.continue);
    expect(stage.el.textContent, "a takeover's screen named another mailbox").not.toContain(ONE.address);
    await stage.press(O.agree);
    expect(calls).toEqual([{ id: "mb-9", body: { screening: WINDOW, intent: "takeover" } }]);
    /* Nobody decided about the other two: the first run goes on to them, both on one screen, one press. */
    expect(stage.address(), "two connected mailboxes were never asked about").toBe("#/first-run?mailbox=mb-1");
    expect(stage.el.textContent).toContain(ONE.address);
    expect(stage.el.textContent).toContain(TWO.address);
    expect(stage.el.textContent).not.toContain(HELD.address);
    await stage.press(O.agree);
    expect(calls.slice(1)).toEqual([
      { id: "mb-1", body: JOIN },
      { id: "mb-2", body: JOIN },
    ]);
    expect(stage.address()).toBe("#/first-run?mailbox=mb-1");
  });

  it("a takeover chosen by name stays its mailbox's own screen when the holder has let go since", async () => {
    const { calls, organize } = recorded();
    const stage = await mountStage({ rows: [HELD, ONE, TWO], at: "#/first-run?mailbox=mb-9", verbs: { organize } });
    await stage.pick(O.elsewhereChoiceHere);
    await stage.press(O.continue);
    await stage.move([{ ...HELD, organizedBy: null, organizerState: null }, ONE, TWO]);
    expect(stage.el.textContent, "the screen named mailboxes the press does not send").not.toContain(ONE.address);
    expect(stage.el.textContent).not.toContain(O.organizeConnectedNote);
    await stage.press(O.agree);
    expect(calls).toEqual([{ id: "mb-9", body: { screening: WINDOW, intent: "takeover" } }]);
  });

  it("a mailbox the door has not looked at yet keeps its own question: not named, nothing sent for it", async () => {
    const { calls, organize } = recorded();
    const unlooked = { ...TWO, organizerChecked: false };
    const stage = await mountStage({ rows: [ONE, unlooked, THREE], at: "#/first-run?mailbox=mb-1", verbs: { organize } });
    expect(stage.el.textContent).toContain(ONE.address);
    expect(stage.el.textContent).toContain(THREE.address);
    expect(stage.el.textContent, "a mailbox nobody looked at was named for the press").not.toContain(TWO.address);
    await stage.press(O.agree);
    expect(calls).toEqual([
      { id: "mb-1", body: JOIN },
      { id: "mb-3", body: JOIN },
    ]);
    expect(stage.address()).toBe("#/first-run?mailbox=mb-1");
  });

  it("the pull waits for the senders this mailbox's count showed, whichever mailbox the press sent last", async () => {
    const over = { importOver: true, initialImportCompletedAt: "2026-10-19T00:00:00.000Z" };
    const { organize } = recorded();
    const stage = await mountStage({
      rows: [{ ...ONE, ...over }, { ...TWO, ...over }],
      at: "#/first-run?mailbox=mb-1",
      door: "cloud",
      verbs: {
        ai: "off",
        organize,
        countDecision: async () => ({ letters: 5, senders: 2, total: 5, complete: true, mirrored: true }),
      },
    });
    await stage.press(O.agree);
    expect(stage.el.querySelector(`[aria-label="${O.pullLocal}"]`), "the run went on over an empty queue").not.toBeNull();
    stage.unmount();
  });

  it("↵ sends nothing while a named mailbox's count has not answered", async () => {
    const { calls, organize } = recorded();
    const stage = await mountStage({
      rows: [ONE, TWO],
      at: "#/first-run?mailbox=mb-1",
      verbs: { organize, countDecision: () => new Promise(() => {}) },
    });
    await act(async () => {
      fireEvent.submit(stage.el.querySelector("h1")!.closest("form")!);
    });
    expect(calls).toEqual([]);
  });

  it("a mailbox that appears is named with its count before it is sent, and one another install took leaves the screen and the press", async () => {
    const { calls, organize } = recorded();
    const stage = await mountStage({
      rows: [ONE, TWO],
      at: "#/first-run?mailbox=mb-1",
      verbs: {
        organize,
        countDecision: async () => ({ letters: 7, senders: 1, total: 7, complete: true, mirrored: true }),
      },
    });
    expect(stage.el.textContent).not.toContain(THREE.address);
    await stage.move([ONE, TWO, THREE]);
    expect(stage.el.textContent).toContain(THREE.address);
    await stage.move([ONE, { ...HELD, id: TWO.id, address: TWO.address }, THREE]);
    expect(stage.el.textContent).not.toContain(TWO.address);
    await stage.press(O.agree);
    expect(calls).toEqual([
      { id: "mb-1", body: { ...JOIN, screenBacklog: true } },
      { id: "mb-3", body: { ...JOIN, screenBacklog: true } },
    ]);
  });

  it("a join the door refuses over a live holder leaves that mailbox to its own question, and the others are organized", async () => {
    const calls: string[] = [];
    const stage = await mountStage({
      rows: [ONE, TWO, THREE],
      at: "#/first-run?mailbox=mb-1",
      verbs: {
        organize: async (id) => {
          calls.push(id);
          return id === "mb-2" ? "held" : "stored";
        },
      },
    });
    await stage.press(O.agree);
    expect(calls).toEqual(["mb-1", "mb-2", "mb-3"]);
    expect(stage.address()).toBe("#/first-run?mailbox=mb-2");
    /* The rows may still read the two just agreed as undecided for a moment: they are not named again. */
    expect(stage.el.textContent).toContain(TWO.address);
    expect(stage.el.textContent, "a mailbox agreed a moment ago was named again").not.toContain(ONE.address);
    await stage.press(O.agree);
    expect(calls).toEqual(["mb-1", "mb-2", "mb-3", "mb-2"]);
  });

  it("the second factor is asked once for the shared press, and the verified press sends each named mailbox once", async () => {
    const calls: string[] = [];
    let refuse = true;
    const stage = await mountStage({
      rows: [ONE, TWO, THREE],
      at: "#/first-run?mailbox=mb-2",
      door: "selfhost",
      verbs: {
        organize: async (id) => {
          calls.push(id);
          if (refuse) {
            refuse = false;
            throw Object.assign(new Error("step-up required"), { status: 403, code: "step_up_required", details: {} });
          }
          return "stored";
        },
      },
    });
    await stage.press(O.agree);
    expect(calls, "a mailbox was sent past the refusal").toEqual(["mb-1"]);
    await stage.press("verify");
    expect(calls).toEqual(["mb-1", "mb-1", "mb-2", "mb-3"]);
  });

  it("a second press while the first is on its way sends nothing more", async () => {
    const calls: string[] = [];
    let answer: (outcome: string) => void = () => {};
    const stage = await mountStage({
      rows: [ONE, TWO],
      at: "#/first-run?mailbox=mb-1",
      verbs: {
        organize: (id) => {
          calls.push(id);
          return new Promise<string>((resolve) => (answer = resolve));
        },
      },
    });
    const form = stage.el.querySelector("h1")!.closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(calls).toEqual(["mb-1"]);
    await act(async () => answer("stored"));
    await act(async () => answer("stored"));
    expect(calls).toEqual(["mb-1", "mb-2"]);
  });

  it("bounds each mailbox's call on its own: three answers of 12 seconds each are one Agree that works", async () => {
    vi.useFakeTimers();
    const calls: { id: string; signal: AbortSignal | undefined }[] = [];
    const stage = await mountStage({
      rows: [ONE, TWO, THREE],
      at: "#/first-run?mailbox=mb-1",
      verbs: {
        organize: (id, _body, signal) => {
          calls.push({ id, signal });
          return new Promise<string>((resolve) => setTimeout(() => resolve("stored"), 12_000));
        },
      },
    });
    const form = stage.el.querySelector("h1")!.closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000);
      });
    }
    expect(calls.map((c) => c.id)).toEqual(["mb-1", "mb-2", "mb-3"]);
    expect(calls.every((c) => c.signal instanceof AbortSignal && !c.signal.aborted), "a call was sent unbound or cut off").toBe(true);
    expect(stage.el.textContent).not.toContain(O.writeTimedOut);
    expect(stage.el.textContent).not.toContain(O.writeTimedOutSome.split("{addresses}")[0]!);
  });

  it("a mailbox whose call passes its bound is cancelled and named; the others stay organized, and Agree again sends it", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const late: ((outcome: string) => void)[] = [];
    let cut: AbortSignal | undefined;
    let hang = true;
    const stage = await mountStage({
      rows: [ONE, TWO, THREE],
      at: "#/first-run?mailbox=mb-1",
      verbs: {
        organize: (id, _body, signal) => {
          calls.push(id);
          if (id === "mb-2" && hang) {
            hang = false;
            cut = signal;
            return new Promise<string>((resolve) => late.push(resolve));
          }
          return Promise.resolve("stored");
        },
      },
    });
    const form = stage.el.querySelector("h1")!.closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(calls).toEqual(["mb-1", "mb-2"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    });
    expect(cut?.aborted, "the call past its bound was not cancelled").toBe(true);
    expect(calls, "the mailbox after the slow one was never asked").toEqual(["mb-1", "mb-2", "mb-3"]);
    expect(stage.el.textContent).toContain(O.writeTimedOutSome.replace("{addresses}", TWO.address));
    /* The answer that arrives after the bound changes nothing. */
    await act(async () => late[0]!("stored"));
    expect(stage.el.textContent).toContain(O.writeTimedOutSome.replace("{addresses}", TWO.address));
    await act(async () => {
      fireEvent.submit(stage.el.querySelector("h1")!.closest("form")!);
    });
    expect(calls.slice(3)).toContain("mb-2");
    expect(stage.el.textContent).not.toContain(O.writeTimedOutSome.replace("{addresses}", TWO.address));
  });
});
