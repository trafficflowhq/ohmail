/**
 * The files of drafts for a host that keeps them itself, a computer's own engine: apart from the mail entry, because a phone's engine
 * loads that one whole, keeps no files and speaks no Postgres.
 */
export { DraftFilesService } from "./draft-files-service.js";
export { DraftFileLostError, draftFileStore } from "./draft-file-store.js";
