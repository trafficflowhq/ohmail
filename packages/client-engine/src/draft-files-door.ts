/**
 * The files of a draft on the account's server, as this device asks for them.
 *
 * The server has four routes for them (`POST /drafts/:id/files` and the three below it, and
 * `/hello` names whether this server keeps them at all). This is the one small object the engine
 * gets that calls them; nothing runs at import — types only.
 */
import type {
  DraftFileAnnounceBody,
  DraftFileAnswer,
  DraftFileDTO,
  DraftFilePieceBody,
  DraftFilePieceDTO,
} from "@ohmail/wire";

/** The files of a draft on the account's server, as this device asks for them. A refusal throws MutationRejectedError. */
export interface DraftFilesDoor {
  /** Does this server keep the files of drafts? `false` only from ohmail's own answer without it; `null`: no answer, which is never a no. */
  kept(): Promise<boolean | null>;
  announce(draftId: string, body: DraftFileAnnounceBody, signal?: AbortSignal): Promise<{ answer: DraftFileAnswer; seq: number | null }>;
  piece(draftId: string, file: string, body: DraftFilePieceBody, signal?: AbortSignal): Promise<{ file: DraftFileDTO; seq: number | null }>;
  read(draftId: string, file: string, piece: number, signal?: AbortSignal): Promise<DraftFilePieceDTO>;
  remove(draftId: string, file: string, signal?: AbortSignal): Promise<void>;
}