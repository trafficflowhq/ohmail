import { randomBytes } from "node:crypto";
import type { KeyProvider } from "./auth/crypto.js";
import { openBytes, SEAL_KEY_BYTES, sealBytes } from "./sealed-bytes.js";
import {
  SCHEDULE_FILES_MAX_AHEAD_MS, SCHEDULED_FILES_QUOTA,
  type PiecePlace, type ScheduledFileSealer, type ScheduledFilesKeeping,
} from "./scheduled-send-files.js";
import { SEND_STAGED_OBJECT_MAX_BYTES } from "./send-service.js";

/**
 * A SERVER'S SEAL ON A SCHEDULED LETTER'S FILES (mail 0180). Every piece gets its own random
 * AES-256-GCM key, and that key is wrapped by the key ring exactly as a mailbox password is
 * (`KeyProvider.encrypt`, the current version), so a rotation re-wraps the key
 * (`WRAPPED_SECRET_SITES`) and never the bytes. The additional data binds the piece to its account,
 * draft, file and place; the appointment's key is left out, so the same piece stays openable under a
 * new appointment key. Server-only: a host hands it to the route and the pass through
 * `ApiServices.scheduledFiles`, and neither packages/api nor an engine bundle imports this module.
 */

const placeOf = (at: PiecePlace): string =>
  `ohmail/scheduled-file/1\n${at.accountId}\n${at.draftId}\n${at.fileNo}\n${at.seq}`;

export function scheduledFileSealer(kp: KeyProvider): ScheduledFileSealer {
  return {
    async seal(piece, at) {
      const key = randomBytes(SEAL_KEY_BYTES);
      try {
        const sealed = sealBytes(key, placeOf(at), piece);
        const wrapped = await kp.encrypt(key.toString("base64"));
        return { rawB64: sealed.toString("base64"), dekEnc: wrapped.ciphertext, dekKeyVersion: wrapped.keyVersion };
      } finally {
        key.fill(0);
      }
    },
    async open(row, at) {
      const key = Buffer.from(await kp.decrypt(row.dekEnc, row.dekKeyVersion), "base64");
      try {
        return openBytes(key, placeOf(at), Buffer.from(row.rawB64, "base64"));
      } finally {
        key.fill(0);
      }
    },
  };
}

/** A server's declaration: sealed under this ring, seven days ahead, the staging object ceiling, the quota. */
export function keepScheduledFilesSealed(kp: KeyProvider): ScheduledFilesKeeping {
  return {
    atRest: "sealed",
    sealer: scheduledFileSealer(kp),
    maxAheadMs: SCHEDULE_FILES_MAX_AHEAD_MS,
    // The largest file any door can hand a server (the staging bucket's per-object ceiling).
    maxTotalBytes: SEND_STAGED_OBJECT_MAX_BYTES,
    quota: SCHEDULED_FILES_QUOTA,
  };
}
