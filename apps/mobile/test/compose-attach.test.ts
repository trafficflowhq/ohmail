/**
 * ═══ THE PHONE COMPOSER'S ATTACHMENTS — the admit rule, the shared bound, the send lock, the
 * wire (PHONE-COMPOSE-HAS-NO-ATTACHMENTS; THE cap discrepancy) ═════════════════════════════
 *
 * Three layers, each asked where it is real:
 *  · the PURE rules (`src/compose/attach.ts`) — the admit pipeline mirrored from the webapp's
 *    `ComposeAttach` (cap → duplicate → notes), the needs-content predicate mirrored from the
 *    webapp's `sendNeedsContent`, and the cap read from the ONE shared bound
 *    (`composeAttachCap`, `@ohmail/client-engine` — the same function the web form renders);
 *  · the WIRING (`src/ui/MessageActions.tsx`, read as text — this workspace has no RN
 *    renderer): the sheet judges the shared predicate, the Send press on a content-less reply
 *    says the sentence, both send arms carry the files, the pickers live behind the native twin;
 *  · the WIRE (the loopback mail server, the same `bootEngine` composition the app runs): an
 *    attachment-only reply SENDS with the files base64 on `POST /drafts/:id/send` (they ride
 *    the send, not the draft — the adapter's own contract), and an empty reply refuses with
 *    NOTHING on the wire.
 *
 * ── MUTATIONS WATCHED (each parked and restored through `mutation-control.sh`) ──────────────
 *  · `attach-cap.ts`: `bounds.push(composeAttachBudgetFor(mailboxMax))` → `bounds.push(mailboxMax)`
 *    ⇒ the announced-SIZE rows RED (the face value is not a raw-byte budget);
 *  · `attach.ts`: `phoneSendNeedsContent` back to the body-only rule (`&& o.attachmentCount === 0`
 *    dropped) ⇒ the attachment-is-content rows RED;
 *  · `attach.ts`: the duplicate identity narrowed to filename alone ⇒ the same-name-different-bytes
 *    row RED;
 *  · `world.tsx`: the by-reference binding re-declared as the five-arg lambda it used to be ⇒ the
 *    wire cases RED — THE DEFECT reproduced: the facade dropped `attachments` silently, the
 *    sheet showed the row, the wire carried nothing, and an attachment-only press was a silent
 *    no-op. The wire cases below therefore drive the app's own chain (`stableActions` over the
 *    live actions — the world facade contributes no code for these two verbs any more), never the
 *    live layer alone, which is the double that answered differently;
 *  · `attach.ts`: the empty-bytes belt dropped from `admitPicked` ⇒ the bytes-absent row RED.
 *  · `attach.ts`: the `nameFromPick` arm dropped from the duplicate identity ⇒ the re-picked
 *    photo row RED (each pick names the same picture anew, so it was listed twice).
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
/* @reads: apps/mobile/src/ui/MessageActions.tsx apps/mobile/src/state/world.tsx apps/mobile/src/compose/attach-native.ts
   Read by a path built at runtime, so no landing pass selects this file when that source
   moves — the shape `reads-list.mjs` exists for. */

  COMPOSE_ATTACH_MAX_TOTAL_BYTES,
  composeAttachBudgetFor,
  composeAttachCap,
} from "@ohmail/client-engine";
import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import type { PhoneMailbox } from "../src/net/mailboxes";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { Copy } from "../src/copy";
import { DE } from "../src/copy.de";
import { phoneUploadAdmits } from "../src/engine/boot";
import { connectProfile, helloReader, type PairingEnv } from "../src/net/pairing";
import { BearerRegistry } from "../src/net/bearer-registry";
import { ServerProfileStore } from "../src/state/servers";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const MIB = 1024 * 1024;

/** One picked file of an exact size — base64 of `n` bytes, so the accounting is the real one. */

/** A mailbox row with only the fields the cap reads. */
function box(id: string, smtpMaxSizeBytes: number | null): PhoneMailbox {
  return {
    id, address: `${id}@fake.test`, organizerRole: null, organizeConsentedAt: null,
    organizedBy: null,
    organizedByThisInstall: false, organizerState: null, status: null, junkFolder: null, sentFolder: null,
    smtpMaxSizeBytes, firstSyncStopFolder: null,
  };
}








/* ── the wire — the same bootEngine composition the app runs, against the loopback server ──── */

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};


const wire = (fake: ReturnType<typeof mailServer>, method: string, path: string) =>
  fake.seen.filter((r) => r.method === method && r.url === path);



/* A Cloud phone stages a file past the inline body; the bearer never leaves its origin. */
describe("a Cloud phone stages a large file, sent once, with no credential on the upload", () => {
  const peerTo = [{ name: null, address: "peer@fake.test" }];




  it("admits only an https grant on a named host with no credentials in it", () => {
    expect(phoneUploadAdmits("https://storage.example.org/o/1?token=t")).toBe(true);
    for (const url of ["http://storage.example.org/o/1", "https://127.0.0.1/o", "https://localhost/o", "https://storage/o",
      "https://a:b@storage.example.org/o", "not a url"]) expect(phoneUploadAdmits(url), url).toBe(false);
  });

});

/* The session the app builds from a stored profile: its door decides staging, its /hello arms it. */
