import { expect, it } from "vitest";
import { draftRowToDTO, draftRowToSnapshotDTO } from "../src/dto/materialize.js";
import { invitationAnswerKey } from "../src/invitation-answer-draft.js";

it("marks invitation replies in snapshots and deltas without exposing the workflow identifier", () => {
  const now = new Date();
  const row = {
    id: "answer", mailboxId: "mailbox", inReplyToMessageId: "letter", subject: "Meeting", body: "Yes",
    status: "draft", createdAt: now, updatedAt: now,
    workflowDedupKey: invitationAnswerKey("account", "letter", "accepted", null),
  } as Parameters<typeof draftRowToDTO>[0];
  for (const project of [draftRowToDTO, draftRowToSnapshotDTO]) {
    expect(project(row)).toMatchObject({ invitationReply: true, inReplyToMessageId: "letter" });
    expect(project(row)).not.toHaveProperty("workflowDedupKey");
    expect(project({ ...row, workflowDedupKey: null })).not.toHaveProperty("invitationReply");
  }
});
