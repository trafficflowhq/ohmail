/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import { MutationRejectedError, type MutationResult, type OhmailEngine } from "@ohmail/client-engine";
import { EMPTY_COMPOSE, draftEchoSlot } from "../../src/writing/compose.js";
import { DraftUpdates } from "../../src/writing/draft-updates.js";

it("follows only the queued update seen at discard when its receipt arrives during conflict recovery", async () => {
  for (const ours of [false, true]) {
    let row = { id: "letter", status: "draft", contentRevision: "original" } as EngineDraft;
    const done: MutationResult = {
      status: "confirmed",
      id: "save",
      key: "save",
      seq: 7,
      revision: "written",
    };
    const refused: MutationResult = {
      ...done,
      status: "rolled_back",
      id: "discard",
      error: new MutationRejectedError("Changed", { status: 409, code: "draft_changed", retryable: false }),
    };
    const syncOnce = vi.fn(async () => {
      row = { ...row, contentRevision: "written", updatedAt: new Date(7).toISOString() };
      update.end(done, vi.fn());
    });
    const engine = { confirmedDraft: () => row, syncOnce } as unknown as OhmailEngine;
    const updates = new DraftUpdates(engine, "person");
    const update = updates.begin(row.id, { ...EMPTY_COMPOSE, body: "last words" }, "original", row);
    update.end({ status: "queued", id: "save", key: "save", seq: null }, vi.fn());
    const issue = vi.fn(async ({ ifContentRevision }: { ifContentRevision?: string }) =>
      ifContentRevision === "written" ? done : refused,
    );
    const discard = (ticket: string) =>
      updates.discard(row.id, { ifContentRevision: "original" }, issue, () => true, vi.fn(), ticket);
    const result = await discard(ours ? update.entry.ticket : "another-editor");
    if (!ours) {
      expect(result.status).toBe("rolled_back");
      expect(issue).toHaveBeenCalledTimes(1);
      continue;
    }
    expect(result.status).toBe("confirmed");
    expect(issue.mock.calls.map(([guard]) => guard)).toEqual([
      { ifContentRevision: "original" },
      { ifContentRevision: "written", ifUpdatedAt: row.updatedAt },
    ]);
  }
});

function mirror() {
  const rows = new Map<string, EngineDraft>();
  const deleted = new Set<string>();
  let seq = 2;
  const engine = {
    confirmedDraft: (id: string) => rows.get(id),
    store: {
      record: () => ({ seq }),
      getCursor: () => String(seq),
      isTombstoned: (_type: string, id: string) => deleted.has(id),
    },
  } as unknown as OhmailEngine;
  const updates = new DraftUpdates(engine, "letters");
  const save = (id: string) => {
    const first = {
      id,
      status: "draft",
      body: "before",
      contentRevision: "earlier",
      updatedAt: new Date(1).toISOString(),
    } as EngineDraft;
    rows.set(id, first);
    const update = updates.begin(id, { ...EMPTY_COMPOSE, body: "mine" }, "earlier", first);
    update.end({ id, key: id, status: "confirmed", seq: null, revision: "later" }, vi.fn());
    return first;
  };
  return {
    rows,
    deleted,
    engine,
    updates,
    save,
    advance: () => {
      seq += 2;
    },
  };
}

it("accepts a later account edit back to the original words after an unsequenced answer", () => {
  const { save, updates, rows, advance, engine } = mirror();
  const first = save("restored");
  expect(updates.latestRow(first).body).toBe("mine");
  advance();
  const back = { ...first, updatedAt: new Date(100).toISOString() };
  rows.set(first.id, back);
  expect(updates.latestRow(back)).toBe(back);
  const reopened = new DraftUpdates(engine, "letters");
  expect(reopened.latestRow(back)).toBe(back);
  expect(reopened.begin(back.id, EMPTY_COMPOSE, "earlier", back).entry.revision).toBe("earlier");
});

it("bounds confirmed copies by count", () => {
  const { save } = mirror();
  for (let i = 0; i < 70; i++) save("copy-" + i);
  const copies = Array.from({ length: 70 }, (_, i) => draftEchoSlot("letters", "copy-" + i).read()).filter(
    Boolean,
  );
  expect(copies.length).toBeGreaterThan(0);
  expect(copies.length).toBeLessThanOrEqual(64);
  expect(draftEchoSlot("letters", "copy-69").read()).toBeTruthy();
});

it("expires an old confirmed copy after reload without touching another account", () => {
  const { save, engine } = mirror();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const first = save("aging");
    const other = new DraftUpdates(engine, "separate");
    other
      .begin(first.id, EMPTY_COMPOSE, "earlier", first)
      .end({ id: first.id, key: first.id, status: "confirmed", seq: null, revision: "other" }, vi.fn());
    expect(draftEchoSlot("letters", "aging").read()).toBeTruthy();
    clock.mockReturnValue(now + 8 * 86400000);
    new DraftUpdates(engine, "letters").reconcile();
    expect(draftEchoSlot("letters", "aging").read()).toBeNull();
    expect(draftEchoSlot("separate", "aging").read()).toBeTruthy();
  } finally {
    clock.mockRestore();
  }
});

it("retires sent and deleted echoes after reload without opening either row", () => {
  const { rows, deleted, save, engine } = mirror();
  const sent = save("sent");
  save("removed");
  save("waiting");
  expect(draftEchoSlot("letters", "sent").read()).toBeTruthy();
  expect(draftEchoSlot("letters", "removed").read()).toBeTruthy();
  rows.set(sent.id, { ...sent, status: "sent" });
  rows.delete("removed");
  deleted.add("removed");
  new DraftUpdates(engine, "letters").reconcile();
  expect(draftEchoSlot("letters", "sent").read()).toBeNull();
  expect(draftEchoSlot("letters", "removed").read()).toBeNull();
  expect(draftEchoSlot("letters", "waiting").read()).toBeTruthy();
});
