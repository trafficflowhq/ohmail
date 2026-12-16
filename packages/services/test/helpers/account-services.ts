import {
  ContactsService,
  dbFor,
  DraftsService,
  makeMailboxService,
  ThreadService,
  userFoldersByIds,
  type Db,
  type ServiceContext,
} from "../../src/index.js";

/** Run account actions on the request connection while a background pass uses its own. */
export function accountServices(
  db: Db,
  request: Pick<ServiceContext, "accountId" | "userId" | "now" | "requestId">,
) {
  const ctx = { ...request, db: dbFor(db, request.accountId) };
  return {
    ctx,
    thread: new ThreadService(),
    drafts: new DraftsService(),
    contacts: new ContactsService(),
    mailbox: makeMailboxService({ allowance: async () => {}, signatureChecks: false }),
    folders: (ids: readonly string[], purpose?: "preference") =>
      userFoldersByIds(db, ctx.accountId, ids, purpose),
  };
}
