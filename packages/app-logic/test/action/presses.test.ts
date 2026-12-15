/**
 * ACTION'S PRESSES: Done and Not action on a letter, and Settings' Off and exclusions. Each acts on this device at
 * once, tells the server, and reports with one Undo that takes back exactly what it did.
 */
import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import {
  actionPresses,
  actionSettingsPresses,
  type ActionEdit,
  type ActionSettings,
} from "../../src/action/index.js";

const letter = (over: Partial<EngineMessage> = {}): EngineMessage =>
  ({
    id: "m1",
    unread: true,
    from: { name: "Kassenwerk", address: "billing@kassenwerk.example" },
    folder: "ohmail/Receipts",
    needsAction: { reason: "Card declined", deadline: null },
    ...over,
  }) as EngineMessage;

const view = (over: Partial<ActionSettings> = {}): ActionSettings => ({
  on: true,
  aiEnabled: true,
  excluded: [],
  recent: [],
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

function letterParts(answer: (edit: ActionEdit) => Promise<ActionSettings>) {
  const edits: ActionEdit[] = [];
  const settled: [readonly string[], boolean][] = [];
  const reports: { said: string; undo?: () => void }[] = [];
  const presses = actionPresses({
    settle: (ids, s) => settled.push([ids, s]),
    change: (edit) => {
      edits.push(edit);
      return answer(edit);
    },
    report: (said, options) => reports.push({ said, undo: options?.onAction }),
    words: {
      done: "Done",
      undo: "Undo",
      failed: "Nothing changed. Try it again.",
      refused: "Nothing changed.",
      returned: (sender, place) => `${sender} · ${place}`,
    },
    sender: (m) => m.from.name ?? m.from.address,
    origin: () => "Receipts",
  });
  return { presses, edits, settled, reports };
}

describe("Done on a letter in Action", () => {
  it("marks it read and writes done; Undo marks it unread and reopens it with the stamp the server named", async () => {
    const { presses, edits, reports } = letterParts(async (edit) =>
      edit.kind === "resolve"
        ? view({ resolved: true, settledAt: "stamp-1" })
        : view({ returned: { ids: ["m1"], places: [] } }),
    );
    presses.done(letter());
    await flush();
    expect(edits).toEqual([{ kind: "resolve", messageId: "m1", outcome: "done" }]);
    expect(reports.map((r) => r.said)).toEqual(["Done"]);
    reports[0]!.undo!();
    await flush();
    expect(edits.at(-1)).toEqual({ kind: "reopen", messageId: "m1", settledAt: "stamp-1" });
  });

  it("reports the refusal without offering Undo when the server rejects the press", async () => {
    const { presses, reports } = letterParts(async () => Promise.reject(new Error("refused")));
    presses.done(letter());
    await flush();
    expect(reports.map((r) => r.said)).toEqual(["Nothing changed. Try it again."]);
  });
});

describe("Not action on a letter in Action", () => {
  it("takes it off at once with every letter the server returned, says where it went, and one Undo brings them all back", async () => {
    const { presses, edits, settled, reports } = letterParts(async (edit) =>
      edit.kind === "resolve"
        ? view({
            resolved: true,
            settledAt: "stamp-2",
            returned: { ids: ["m1", "m2"], places: ["receipts"] },
          })
        : view({ returned: { ids: ["m1", "m2"], places: [] } }),
    );
    presses.notAction(letter());
    expect(settled[0]).toEqual([["m1"], true]);
    await flush();
    expect(edits[0]).toEqual({ kind: "resolve", messageId: "m1", outcome: "not_action" });
    expect(settled.at(-1)).toEqual([["m1", "m2"], true]);
    expect(reports.map((r) => r.said)).toEqual(["Kassenwerk · Receipts"]);
    reports[0]!.undo!();
    await flush();
    expect(settled.at(-1)).toEqual([["m1", "m2"], false]);
    expect(edits.at(-1)).toEqual({ kind: "reopen", messageId: "m1", settledAt: "stamp-2" });
  });

  it("offers no Undo where the letter was already settled elsewhere", async () => {
    const { presses, reports } = letterParts(async () => view({ resolved: false }));
    presses.notAction(letter());
    await flush();
    expect(reports).toEqual([{ said: "Nothing changed.", undo: undefined }]);
  });
});

function settingsParts(answer: (edit: ActionEdit) => ActionSettings, standing: readonly string[] = []) {
  const edits: ActionEdit[] = [];
  const settled: [readonly string[], boolean][] = [];
  const reports: { said: string; undo?: () => void }[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const presses = actionSettingsPresses({
    change: (edit, after) => {
      edits.push(edit);
      after?.(answer(edit));
    },
    settle: (ids, s) => settled.push([ids, s]),
    standing: () => standing,
    report: (said, undo, signal) => {
      reports.push({ said, undo });
      signals.push(signal);
    },
    words: {
      off: (count, places) => `${count} · back to ${places.join(" and ")}`,
      excluded: "The exclusion applies.",
      removed: "You removed the entry.",
    },
  });
  return { presses, edits, settled, reports, signals };
}

describe("Settings › Action", () => {
  it("retires the Off report and its Undo when Action is switched back on", () => {
    const off = { settledAt: "later", since: "before", screenedSince: null, returned: 1, places: ["News"] };
    const { presses, edits, reports, signals } = settingsParts((edit) =>
      edit.kind === "enable" && !edit.enabled ? view({ on: false, off }) : view(),
    );
    presses.turn(false);
    expect(reports[0]?.undo).toBeDefined();
    presses.turn(true);
    reports[0]!.undo!();
    expect(edits.map((edit) => edit.kind)).toEqual(["enable", "enable"]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it("Off sends every letter in Action back at once, says how many and where, and Undo turns it on with them", () => {
    const off = {
      settledAt: "s",
      since: "a",
      screenedSince: null,
      returned: 2,
      places: ["News", "Receipts"],
    };
    const { presses, edits, settled, reports } = settingsParts(
      (edit) =>
        edit.kind === "enable"
          ? view({
              on: false,
              off,
              returned: { ids: ["m1", "m2"].slice(0, off.returned), places: off.places },
            })
          : view({ returned: { ids: ["m1", "m2"], places: [] } }),
      ["m1", "m2"],
    );
    presses.turn(false);
    expect(edits).toEqual([{ kind: "enable", enabled: false }]);
    expect(settled).toEqual([[["m1", "m2"], true]]);
    expect(reports.map((r) => r.said)).toEqual(["2 · back to News and Receipts"]);
    reports[0]!.undo!();
    expect(edits.at(-1)).toEqual({ kind: "undo_off", settledAt: "s", since: "a", screenedSince: null });
    expect(settled.at(-1)).toEqual([["m1", "m2"], false]);
  });

  it("Off still reports where the server names no stamp it was on since, but offers no Undo", () => {
    const off = { settledAt: "s", since: null, screenedSince: null, returned: 1, places: ["News"] };
    const { presses, settled, reports } = settingsParts(
      (edit) =>
        edit.kind === "enable"
          ? view({
              on: false,
              off,
              returned: { ids: ["m1", "m2"].slice(0, off.returned), places: off.places },
            })
          : view({ returned: { ids: ["m1", "m2"], places: [] } }),
      ["m1"],
    );
    presses.turn(false);
    expect(settled).toEqual([[["m1"], true]]);
    expect(reports).toEqual([{ said: "1 · back to News", undo: undefined }]);
  });

  it("On checks new mail only: nothing returns and nothing is reported", () => {
    const { presses, edits, settled, reports } = settingsParts(() => view());
    presses.turn(true);
    expect(edits).toEqual([{ kind: "enable", enabled: true }]);
    expect(settled).toEqual([]);
    expect(reports).toEqual([]);
  });

  it("an exclusion by hand sends that sender's letters back, and Undo checks it again with them", () => {
    const { presses, edits, settled, reports } = settingsParts(
      (edit) =>
        edit.kind === "exclude"
          ? view({ settledAt: "x", returned: { ids: ["m3"], places: ["reads"] } })
          : view({ returned: { ids: ["m3"], places: [] } }),
      ["m3"],
    );
    presses.exclude("printblitz.example");
    expect(settled).toEqual([[["m3"], true]]);
    expect(reports.map((r) => r.said)).toEqual(["The exclusion applies."]);
    reports[0]!.undo!();
    expect(edits.at(-1)).toEqual({ kind: "include", value: "printblitz.example", settledAt: "x" });
    expect(settled.at(-1)).toEqual([["m3"], false]);
  });

  it("× removes the entry, and Undo excludes it again", () => {
    const { presses, edits, reports } = settingsParts(() => view());
    presses.include("cinderlock.example");
    expect(reports.map((r) => r.said)).toEqual(["You removed the entry."]);
    reports[0]!.undo!();
    expect(edits.at(-1)).toEqual({ kind: "exclude", value: "cinderlock.example", exact: true });
  });
});

it("a rejected Done from a stale device does not offer Undo", async () => {
  const { presses, reports } = letterParts(async () => view({ resolved: false }));
  presses.done(letter());
  await flush();
  expect(reports.some((report) => typeof report.undo === "function")).toBe(false);
});

it("Off with zero lifts still offers Undo of the switch and watermark", async () => {
  const outcomes: boolean[] = [];
  const presses = actionSettingsPresses({
    change: (edit, after) => {
      if (edit.kind === "enable" && !edit.enabled)
        after?.(
          view({
            on: false,
            off: { settledAt: "later", since: "earlier", screenedSince: null, returned: 0, places: [] },
          }),
        );
    },
    settle: () => undefined,
    standing: () => [],
    report: (_said, undo) => outcomes.push(typeof undo === "function"),
    words: { off: () => "Off", excluded: "", removed: "" },
  });
  presses.turn(false);
  expect(outcomes).toEqual([true]);
});

it.each(["m1", "", null])("waits for the confirmed subset on Not action Undo (%s)", async (id) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { presses, settled, reports } = letterParts(async (edit) => {
    if (edit.kind === "resolve")
      return view({ resolved: true, settledAt: "s", returned: { ids: ["m1", "m2"], places: [] } });
    await pending;
    if (id === null) throw new Error("lost");
    return view({ returned: { ids: id ? [id] : [], places: [] } });
  });
  presses.notAction(letter());
  await flush();
  reports[0]!.undo!();
  expect(settled.filter(([, on]) => !on)).toEqual([]);
  finish();
  await flush();
  expect(settled.filter(([, on]) => !on)).toEqual(id ? [[[id], false]] : []);
});

it.each(["exclude", "off"])("only clears confirmed local IDs on %s Undo", (kind) => {
  const off = { settledAt: "s", since: "a", screenedSince: null, returned: 501, places: ["News"] };
  const { presses, settled, reports } = settingsParts(
    (edit) =>
      edit.kind === "include" || edit.kind === "undo_off"
        ? view({ returned: { ids: ["m2"], places: [] } })
        : view({
            off,
            settledAt: "s",
            returned: { ids: ["m1", "m2", "remote"], places: off.places, count: 501 },
          }),
    ["m1", "m2", "other"],
  );
  if (kind === "off") presses.turn(false);
  else presses.exclude("paper.example");
  reports[0]!.undo!();
  expect(settled).toEqual([
    [["m1", "m2"], true],
    [["m2"], false],
  ]);
});

it("never turns a duplicate into an unstamped removal", () => {
  const { presses, reports } = settingsParts(() => view());
  presses.exclude("paper.example");
  expect(reports.some((r) => r.undo)).toBe(false);
});

it.each(["exclude", "off"])("keeps the original settlement on a lost %s Undo race", (kind) => {
  const off = { settledAt: "s", since: "a", screenedSince: null, returned: 1, places: ["News"] };
  const { presses, settled, reports } = settingsParts(
    (edit) => {
      const undo = edit.kind === "include" || edit.kind === "undo_off";
      return view({
        off,
        settledAt: "s",
        returned: { ids: undo ? [] : ["m1"], places: [], count: undo ? 0 : 1 },
      });
    },
    ["m1", "other"],
  );
  if (kind === "off") presses.turn(false);
  else presses.exclude("paper.example");
  reports[0]!.undo!();
  expect(settled).toEqual([[["m1"], true]]);
});

it("does not infer a local change from the total of a partial reply", () => {
  const { presses, settled, reports } = settingsParts(
    () =>
      view({
        on: false,
        off: { settledAt: "s", since: "a", screenedSince: null, returned: 501, places: ["News"] },
        returned: { ids: [], places: ["News"], count: 501 },
      }),
    ["unrelated"],
  );
  presses.turn(false);
  expect(settled).toEqual([]);
  expect(reports[0]?.said).toBe("501 · back to News");
});

it("does not promise renewed checks while a parent domain is still excluded", () => {
  const { presses, reports, edits } = settingsParts(() =>
    view({ excluded: [{ value: "paperbird.example", learned: false }] }),
  );
  presses.include("mail.paperbird.example");
  expect(reports.map((report) => report.said)).toEqual(["You removed the entry."]);
  reports[0]!.undo!();
  expect(edits.at(-1)).toEqual({ kind: "exclude", value: "mail.paperbird.example", exact: true });
  expect(reports.map((report) => report.said)).not.toContain("mail.paperbird.example · Checked again");
});

it("does not claim a return to Receipts when another device already moved the letter to the Ohbox", async () => {
  const { presses, reports } = letterParts(async () => view({ resolved: false, learned: null }));
  presses.notAction(letter());
  await flush();
  expect(reports.map((report) => report.said)).toEqual(["Nothing changed."]);
});

it("restores the exact exclusion on Undo, even for a learned www host", () => {
  const { presses, reports, edits } = settingsParts(() => view());
  const value = "www.paperbird.example";
  presses.include(value);
  reports[0]!.undo!();
  expect(edits.at(-1)).toEqual({ kind: "exclude", value, exact: true });
});
