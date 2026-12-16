import { dialectOf } from "@trafficflow/db/dialect";
import { and, eq, inArray } from "drizzle-orm";
import {
  accountSettings,
  mailboxes,
  statePreference,
  lockSettingsStamp,
  readAccountSettings,
  recordChanges,
} from "@trafficflow/db";
import {
  isPreferenceDocument,
  isPreferenceOperation,
  preferenceValue,
  readUiPreferences,
  PREFERENCE_BYTES,
  type PreferenceOperation,
} from "@trafficflow/core/ui-preferences";
import {
  bridgeDb,
  bridgeTx,
  claimOrLose,
  withAccountTx,
  type IdempotencyClaim,
  type ServiceContext,
} from "./context.js";
import { userFoldersByIds } from "./folders.js";
import { ServiceError } from "./errors.js";

// The device has one connection. Serial statements alone can interleave two transactions.
let deviceWrites = Promise.resolve();
export async function writeUiPreference(ctx: ServiceContext, operation: unknown, claim: IdempotencyClaim) {
  if (dialectOf(ctx.db) !== "sqlite") return commitPreference(ctx, operation, claim);
  const current = deviceWrites.then(() => commitPreference(ctx, operation, claim));
  deviceWrites = current.then(
    () => {},
    () => {},
  );
  return current;
}

async function commitPreference(ctx: ServiceContext, operation: unknown, claim: IdempotencyClaim) {
  if (!isPreferenceOperation(operation))
    throw new ServiceError("validation_failed", 400, "Invalid preference");
  const { member, mode, value } = operation;
  return withAccountTx(ctx, async (tx) => {
    const now = ctx.now();
    await lockSettingsStamp(tx, ctx.accountId, now);
    const accountDb = bridgeTx(tx);
    const row = await readAccountSettings(accountDb, ctx.accountId);
    const stored = row?.uiPreferences;
    if (
      stored &&
      typeof stored === "object" &&
      "version" in stored &&
      typeof stored.version === "number" &&
      stored.version > 1
    )
      throw new ServiceError("validation_failed", 409, "Unsupported preference format");
    // Start from the same empty projection as a read. Replace an unreadable
    // envelope only when a validated edit commits, under the settings lock.
    const raw = isPreferenceDocument(stored) ? stored : readUiPreferences(null);
    const current =
      member === "subjectHeading"
        ? row?.subjectHeadingAt
          ? { value: row.subjectHeading, stamp: row.subjectHeadingAt.getTime() }
          : undefined
        : readUiPreferences(raw).entries[member];
    if (operation.ifUnchanged !== undefined && operation.ifUnchanged !== (current?.stamp ?? null)) {
      throw new ServiceError("conflict", 409, "Preference changed since the previous attempt");
    }
    if (mode === "seed" && current) {
      await claimOrLose(tx, ctx, claim, { status: 200, json: current });
      return current;
    }
    if (member === "subjectHeading") {
      const stated = await statePreference(
        tx,
        ctx.accountId,
        "subject",
        value === "each" ? "each" : "head",
        now,
      );
      const reply = { value: stated.value, stamp: stated.at.getTime() };
      await claimOrLose(tx, ctx, claim, { status: 200, json: reply });
      return reply;
    }
    if ((member === "folderPins" || member === "folderBranches") && value !== undefined) {
      const ids = Array.isArray(value) ? value : [String(value)];
      if ((await userFoldersByIds(bridgeDb(tx), ctx.accountId, ids, "preference")).size !== ids.length)
        throw new ServiceError("validation_failed", 400, "Unknown folder");
    }
    let next = preferenceValue(current, operation);
    const boxes = preferenceMailboxes(operation);
    if (boxes.length) {
      const found = await accountDb
        .select({ id: mailboxes.id, erasedAt: mailboxes.erasedAt })
        .from(mailboxes)
        .where(and(eq(mailboxes.accountId, ctx.accountId), inArray(mailboxes.id, boxes)));
      if (mode !== "seed" && found.length !== boxes.length)
        throw new ServiceError("validation_failed", 400, "Unknown mailbox");
      const live = new Set(found.filter((box) => box.erasedAt === null).map((box) => box.id));
      if (live.size !== boxes.length) {
        // A dismissal identifies the entire group. Never transfer it to a smaller group.
        if (operation.action === "add") next = current?.value ?? [];
        else if (Array.isArray(next))
          next = next.filter((item) =>
            preferenceMailboxes({ ...operation, value: item }).every((id) => live.has(id)),
          );
        else next = null;
      }
    }
    const entry = {
      value: next,
      stamp: Math.max(now.getTime(), (current?.stamp ?? 0) + 1),
    };
    const document = { ...raw, entries: { ...raw.entries, [member]: entry } };
    if (
      (Array.isArray(entry.value) && entry.value.length > 300) ||
      new TextEncoder().encode(JSON.stringify(document)).length > PREFERENCE_BYTES
    )
      throw new ServiceError("validation_failed", 413, "Preference storage limit reached");
    await accountDb
      .update(accountSettings)
      .set({ uiPreferences: document, updatedAt: now })
      .where(eq(accountSettings.accountId, ctx.accountId));
    await claimOrLose(tx, ctx, claim, { status: 200, json: entry });
    await recordChanges(tx, [
      { accountId: ctx.accountId, entityType: "settings", entityId: ctx.accountId, op: "update" },
    ]);
    return entry;
  });
}

// Values have passed the operation decoder. A stale dismissal can still be removed.
function preferenceMailboxes({ member, value, action }: PreferenceOperation): string[] {
  if (action === "remove" || !value) return [];
  const items = Array.isArray(value) ? value : [String(value)];
  if (member === "calendarMailboxesOff") return items;
  if (member === "junkSweep") return [...new Set(String(value).split(":")[0]!.split(","))];
  if (member !== "organizingNotice") return [];
  const ids = items.flatMap((item) => JSON.parse(item)[2] as string[]);
  return [...new Set(ids.map((id) => id.split(":")[0]!))];
}
