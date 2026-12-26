import type { MailboxProfileEntity } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { rulesShown } from "../src/rules-shown.js";
import { MemoryMirrorStore } from "../src/store.js";
import type { SyncChange } from "../src/types.js";

/**
 * ONE NAME NAMES THE HOLDER ONLY IF EVERY COPY NAMES THAT SAME NAME. A missing name, a blank name
 * or a disagreeing one leaves the holder unset, so settings falls back to its generic word.
 */

const NOW = new Date("2026-09-26T08:00:00.000Z");
const AS_OF = "2026-09-25T09:00:00.000Z";

function profile(mailboxId: string, name: string | null): MailboxProfileEntity {
  return {
    mailboxId, rules: [], asOf: AS_OF,
    from: { kind: "local", name, since: null }, updatedAt: AS_OF, applied: [],
  };
}

async function mirror(entries: MailboxProfileEntity[]): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(entries.map((x, i) => ({
    type: "mailbox_profile", id: x.mailboxId, entity: x, op: "create", seq: i + 1, updatedAt: AS_OF,
  })) as SyncChange[]);
  return store;
}

const shown = async (names: Array<string | null>) =>
  rulesShown(await mirror(names.map((name, i) => profile(`mb-${String(i + 1).padStart(2, "0")}`, name))), {
    readerOnly: true, queued: [], applied: [], now: NOW,
  });

describe("the published holder", () => {
  it("one named copy and one missing: no holder, still published", async () => {
    const out = await shown(["Desk", null]);
    expect(out.source).toBe("published");
    expect(out.holder).toBe(null);
  });

  it("blank names on every copy: no holder", async () => {
    const out = await shown(["   ", "   "]);
    expect(out.source).toBe("published");
    expect(out.holder).toBe(null);
  });

  it("every copy naming the same one: that name", async () => {
    const out = await shown(["Desk", "Desk"]);
    expect(out.source).toBe("published");
    expect(out.holder).toBe("Desk");
  });
});