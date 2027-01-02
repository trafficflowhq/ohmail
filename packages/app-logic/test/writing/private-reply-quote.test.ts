import type { OhmailEngine } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { loadQuotedHistory } from "../../src/writing/quoted-history.js";

function conversation() {
  const messages = ["Group plan", "Private for Axel", "Private for Lina", "New plan\n> Group plan"].map(
    (text, index) => ({
      id: ["group", "axel", "lina", "update"][index]!,
      threadId: "plan",
      folder: "INBOX",
      local: index === 1 || index === 2,
      answersId: index ? "group" : undefined,
      date: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      from: { name: "Pia" },
      time: "Monday",
      snippet: text,
      sensitivity: { no_forward: false },
    }),
  );
  const bodies = new Map(messages.map((m) => [m.id, { state: "ready", text: m.snippet }]));
  const reader = {
    list: (kind: string) => (kind === "message" ? messages : []),
    get: (kind: string, id: string) =>
      kind === "message_body" ? bodies.get(id) : reader.list(kind).find((m) => m.id === id),
  };
  const hydrateBodies = vi.fn();
  const engine = {
    read: () => reader,
    verbRead: () => reader,
    hydrateBodies,
    messageIsGone: () => false,
  } as unknown as OhmailEngine;
  return { engine, hydrateBodies, messages, bodies };
}

it("loads only the group follow-up for a reply, even after two private replies", async () => {
  const { engine, hydrateBodies } = conversation();
  const quote = await loadQuotedHistory(engine, "update", false);
  expect(hydrateBodies.mock.calls).toEqual([[["update"], { urgent: true }]]);
  expect(quote).toEqual([{ id: "update", text: "Pia · Monday\nNew plan\n> Group plan" }]);
});

it.each([false, true])("keeps an earlier letter's own quotation (forward %s)", async (forward) => {
  const { engine, bodies } = conversation();
  bodies.get("lina")!.text = "Yes\n> Noon?";
  expect(await loadQuotedHistory(engine, "lina", forward)).toEqual([
    { id: "lina", text: "Pia · Monday\nYes\n> Noon?" },
  ]);
});

it("never falls back to earlier letters for a missing, gone, protected or incomplete reply", async () => {
  const { engine, messages, bodies } = conversation();
  expect(await loadQuotedHistory(engine, "missing", false)).toEqual([]);
  engine.messageIsGone = (id) => id === "axel";
  expect(await loadQuotedHistory(engine, "axel", false)).toEqual([]);
  messages.at(-1)!.sensitivity.no_forward = true;
  expect(await loadQuotedHistory(engine, "update", false)).toEqual([]);
  bodies.delete("lina");
  expect(await loadQuotedHistory(engine, "lina", false)).toEqual([]);
});

it("quotes a ready letter outside the mirror", async () => {
  const { engine } = conversation();
  engine.read = () => ({ get: () => undefined }) as unknown as ReturnType<OhmailEngine["read"]>;
  engine.readBodyOffMirror = vi.fn().mockResolvedValue({ state: "ready", text: "Off mirror" });
  expect(await loadQuotedHistory(engine, "update", false)).toEqual([
    { id: "update", text: "Pia · Monday\nOff mirror" },
  ]);
});
