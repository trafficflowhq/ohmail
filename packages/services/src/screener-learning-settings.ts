import { and, eq, inArray } from "drizzle-orm";
import { accounts, changeScreenerLearning, messages, readScreenerLearning } from "@trafficflow/db";
import type { ScreenerLearningEdit, ScreenerLearningView } from "@ohmail/wire";
import { bridgeTx, type ServiceContext } from "./context.js";
import { ServiceError } from "./errors.js";
import { requireUuid } from "./ids.js";

function checkedEdit(value: unknown): ScreenerLearningEdit {
  if (value && typeof value === "object" && "kind" in value) {
    if (value.kind === "enable" && "enabled" in value && typeof value.enabled === "boolean") {
      return { kind: value.kind, enabled: value.enabled };
    }
    if (value.kind === "notice" || value.kind === "reset") return { kind: value.kind };
    if (value.kind === "forget" && "id" in value && typeof value.id === "string" && /^[a-f0-9]{64}$/.test(value.id)) {
      return { kind: value.kind, id: value.id };
    }
  }
  throw new ServiceError("validation_failed", 400, "Invalid Screener learning change");
}

export async function screenerLearningSettings(
  ctx: ServiceContext, mailboxId: unknown, edit?: unknown,
): Promise<ScreenerLearningView> {
  const scope = { accountId: ctx.accountId, mailboxId: requireUuid(mailboxId, "mailboxId") };
  const db = bridgeTx(ctx.db);
  const [account] = await db.select({ aiEnabled: accounts.aiEnabled }).from(accounts).where(eq(accounts.id, ctx.accountId));
  const change = edit === undefined ? null : checkedEdit(edit);
  const state = change ? await changeScreenerLearning(db, scope, change, ctx.now())
    : await readScreenerLearning(db, scope, ctx.now());
  if (!state) throw new ServiceError("not_found", 404, "Mailbox not found");
  const recent = state.lessons.slice(-5).reverse();
  const messageIds = recent.flatMap(lesson => lesson.senderKey && lesson.messageId ? [lesson.messageId] : []);
  const senderRows = messageIds.length
    ? await db.select({ id: messages.id, fromName: messages.fromName, fromAddress: messages.fromAddress })
      .from(messages).where(and(eq(messages.accountId, scope.accountId), eq(messages.mailboxId, scope.mailboxId), inArray(messages.id, messageIds)))
    : [];
  const senders = new Map(senderRows.map(row => [row.id, row.fromName?.trim() || row.fromAddress]));
  return {
    enabled: state.enabled, aiEnabled: account?.aiEnabled === true,
    notice: state.notice, text: state.text, updatedAt: state.updatedAt,
    lessons: recent.map(({ id, kind, topic, suggested, previous, chosen, messageId, senderName, authVerdict }) => ({
      id, kind, topic, suggested, previous, chosen,
      ...(messageId && senders.has(messageId) ? { sender: senders.get(messageId) } : senderName ? { sender: senderName } : {}),
      ...(authVerdict !== undefined ? { authVerdict } : {}),
    })),
  };
}
