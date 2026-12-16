import { expect, it } from "vitest";
import { EMPTY_COMPOSE, missingComposeFiles, worthSaving } from "@ohmail/app-logic/writing/compose";
import { worthCreating } from "@ohmail/app-logic/writing/compose-autosave";
import { DraftsService } from "@trafficflow/services";
import { makeCtx } from "../../../packages/services/test/helpers.js";

it("keeps file names on a recovered draft with no words or recipients", async () => {
  const { ctx, mailboxId } = await makeCtx();
  const svc = new DraftsService();
  const names = ["notes.csv", "archive.bin"];
  const fields = { ...EMPTY_COMPOSE, missingAttachmentNames: names, holdMissingAttachments: true as const };
  expect(worthSaving(fields)).toBe(true);
  expect(worthCreating(fields)).toBe(true);
  const { draft } = await svc.create(ctx, {
    mailboxId,
    subject: fields.subject,
    body: fields.body,
    attachmentNames: missingComposeFiles(fields),
  });
  expect((await svc.get(ctx, draft.id)).attachmentNames).toEqual(names);
  await svc.update(ctx, draft.id, { attachmentNames: [] });
  expect((await svc.get(ctx, draft.id)).attachmentNames).toEqual([]);
});
