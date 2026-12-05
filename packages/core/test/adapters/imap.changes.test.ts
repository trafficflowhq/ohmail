import { describe, it, expect, afterEach, vi } from "vitest";
import { ImapFlow } from "imapflow";
import { ImapAdapter, parseRef } from "../../src/adapters/imap.js";
import type { ImapCursor } from "../../src/adapters/imap-types.js";
import type { LetterAsk } from "../../src/adapters/imap-types.js";
import { greenmailConfig, eml } from "./_imapenv.js";
import { FIXTURE_DOOR } from "./_door.js";
import { enumerateSections, locateSections } from "../../src/mime-sections.js";
import { messageFingerprintV2 } from "../../src/identity.js";
import { invitationWithoutEvent, normalizeMime } from "../../src/mime.js";

/** Direct client to seed/mutate the same GreenMail mailbox out-of-band. */
async function raw(cfg: ReturnType<typeof greenmailConfig>) {
  const c = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth, logger: false });
  await c.connect();
  return c;
}
function emptyCursor(): ImapCursor {
  const folders: ImapCursor["folders"] = {};
  for (const f of ["INBOX", "ohmail/Screener", "ohmail/News", "ohmail/Receipts", "ohmail/Screened", "ohmail/Quarantine"]) {
    folders[f] = { uidValidity: "0", uidNext: 0, highestModseq: "0", known: [] };
  }
  return { folders };
}

describe("ImapAdapter.changesSince — fallback path (GreenMail, condstore forced off)", () => {
  let adapter: ImapAdapter | undefined;
  afterEach(async () => { vi.restoreAllMocks(); await adapter?.close(); adapter = undefined; });

  it("reads a provider Junk folder into the mirrored Spam place", async () => {
    const cfg = greenmailConfig();
    const c = await raw(cfg);
    await c.mailboxCreate("Junk");
    await c.append("Junk", eml({ from: "junk@x.example", subject: "provider junk", messageId: "junk@x" }));
    await c.logout();

    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    const batch = await adapter.changesSince(emptyCursor());
    const junk = batch.creates.find((change) => change.locator.folder === "Junk");
    expect(junk?.junk).toBe(true);
  });

  it("initial scan yields creates; an external move is reported as a MOVE (not delete+create)", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    await adapter.ensureFolders(FIXTURE_DOOR);

    const c = await raw(cfg);
    await c.append("INBOX", eml({ from: "anna@x.example", subject: "one", messageId: "m1@x" }));

    // initial sync
    const b1 = await adapter.changesSince(emptyCursor());
    expect(b1.creates).toHaveLength(1);
    expect(b1.moves).toHaveLength(0);
    const created = b1.creates[0];
    expect(created.locator.folder).toBe("INBOX");
    expect(created.raw && created.raw.length).toBeGreaterThan(0);
    const uid = parseRef(created.locator.ref).uid;

    // build the next cursor from b1 (persisted part + known learned)
    const cur = emptyCursor();
    cur.folders["INBOX"] = {
      ...b1.newCursor.folders["INBOX"],
      known: [{ uid, messageId: "m1@x" }],
    };

    // external move INBOX → ohmail/News
    const lock = await c.getMailboxLock("INBOX");
    try {
      await c.messageMove([uid], "ohmail.News", { uid: true }).catch(async () => {
        await c.messageCopy([uid], "ohmail.News", { uid: true }); await c.messageDelete([uid], { uid: true });
      });
    } finally { lock.release(); }

    const b2 = await adapter.changesSince(cur);
    expect(b2.creates).toHaveLength(0);
    expect(b2.deletes).toHaveLength(0);
    expect(b2.moves).toHaveLength(1);
    expect(b2.moves[0].type).toBe("move");
    expect(b2.moves[0].locator.folder).toBe("ohmail/News");

    await c.logout();
  });

  it("UIDVALIDITY mismatch triggers a clean resync (locator refresh, no duplicate delete/create split)", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    const c = await raw(cfg);
    await c.append("INBOX", eml({ from: "bob@x.example", subject: "keep", messageId: "keep@x" }));
    const b1 = await adapter.changesSince(emptyCursor());
    const uid = parseRef(b1.creates[0].locator.ref).uid;

    // stale cursor with a WRONG uidvalidity but the message still known → resync must re-pair it as a move
    const cur = emptyCursor();
    cur.folders["INBOX"] = { uidValidity: "999999", uidNext: 1, highestModseq: "0", known: [{ uid, messageId: "keep@x" }] };

    const b2 = await adapter.changesSince(cur);
    expect(b2.moves).toHaveLength(1);            // same-folder locator refresh
    expect(b2.moves[0].locator.folder).toBe("INBOX");
    expect(b2.creates).toHaveLength(0);
    expect(b2.deletes).toHaveLength(0);

    await c.logout();
  });

  it("slims a new large message and fetches its file only on demand", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    const c = await raw(cfg);
    const boundary = "large-boundary";
    const attachment = Buffer.alloc(1_100_000, 0x41).toString("base64");
    const source = [
      "Message-ID: <large@x>", "From: large@x.example", "To: mila@lichtgrat.example", "Subject: large",
      `Content-Type: multipart/mixed; boundary=\"${boundary}\"`, "", `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8", "", "preview", `--${boundary}`,
      "Content-Type: application/octet-stream", "Content-Disposition: attachment; filename=large.bin",
      "Content-Transfer-Encoding: base64", "", attachment, `--${boundary}--`, "",
    ].join("\r\n");
    await c.append("INBOX", source);
    const batch = await adapter.changesSince(emptyCursor());
    const created = batch.creates.find((change) => change.locator.folder === "INBOX");
    expect(created).toBeDefined();
    expect(created!.raw!.length).toBeLessThan(100_000);
    expect(created!.attachments?.map((a) => a.filename)).toContain("large.bin");
    const file = created!.attachments!.find((a) => a.filename === "large.bin")!;
    expect(file.contentSha256).toBeNull();
    expect(file.bytesOnDemand).toBe(true);
    const fetched = await adapter.fetchPart(created!.locator, file.partId);
    expect(fetched.body.byteLength).toBe(1_100_000);
    await c.logout();
  });

  it("keeps the MIME tree and one fp2 for every slim body shape", async () => {
    const fetches = vi.spyOn(ImapFlow.prototype, "fetch");
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    const c = await raw(cfg);
    const attachment = Buffer.alloc(1_100_000, 0x41).toString("base64");
    const cases: Record<string, string[]> = {
      base64_html: ["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from("<p>Grüße</p>").toString("base64")],
      quoted_printable_latin1: ["Content-Type: text/plain; charset=iso-8859-1", "Content-Transfer-Encoding: quoted-printable", "", "Gr=FC=DFe aus Z=FCrich, 1+1=3D2."],
      alternative_in_mixed: [
        'Content-Type: multipart/alternative; boundary="nested-alt"', "", "--nested-alt", "Content-Type: text/plain; charset=utf-8", "", "plain", "--nested-alt",
        "Content-Type: text/html; charset=utf-8", "", "<p>html</p>", "--nested-alt--",
      ],
      text_with_file: ["Content-Type: text/plain; charset=utf-8", "", "body"],
      attached_message: [
        'Content-Type: message/rfc822; name="meeting.eml"', 'Content-Disposition: attachment; filename="meeting.eml"', "",
        "Subject: Enclosed invitation", "MIME-Version: 1.0", "Content-Type: text/calendar; method=REQUEST", "",
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:enclosed", "DTSTART:20261205T100000Z",
        "SUMMARY:Enclosed meeting", "END:VEVENT", "END:VCALENDAR",
      ],
      calendar_with_file: ["Content-Type: text/calendar; charset=utf-8; method=REQUEST", "", "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "SUMMARY:Meeting", "END:VEVENT", "END:VCALENDAR"],
    };
    const sources = new Map<string, Buffer>();
    for (const [id, body] of Object.entries(cases)) {
      const boundary = `${id}-mixed`;
      const source = Buffer.from([
        `Message-ID: <${id}@x>`, "From: sender@x.example", "To: reader@x.example", `Subject: ${id}`,
        ...(id === "calendar_with_file" ? ["Content-Class: urn:content-classes:calendarmessage"] : []),
        "Date: Thu, 03 Dec 2026 10:00:00 +0000", "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary=\"${boundary}\"`, "",
        `--${boundary}`, ...body, `--${boundary}`, "Content-Type: application/pdf", "Content-Disposition: attachment; filename=agenda.pdf",
        "Content-Transfer-Encoding: base64", "", attachment, `--${boundary}--`, "",
      ].join("\r\n"), "latin1");
      sources.set(id, source);
      await c.append("INBOX", source);
    }
    await c.append("INBOX", eml({ from: "fixture", subject: "small control", messageId: "small-control" }));
    await c.logout();
    const batch = await adapter.changesSince(emptyCursor());
    const sectionFetches = fetches.mock.calls.filter(([, query]) => query.bodyParts);
    expect(sectionFetches.length).toBeGreaterThan(0);
    // A server with BINARY would otherwise transfer-decode these sections before the MIME parser sees them.
    expect(sectionFetches.some(([, , opts]) => opts?.binary)).toBe(false);
    const small = batch.creates.find((change) => change.raw?.includes("Subject: small control"))!;
    expect(small.fingerprintV2).toBeUndefined();
    const calls = fetches.mock.calls;
    expect(calls.filter(([, q]) => q.envelope && q.internalDate && q.size && !q.source)).toHaveLength(1);
    expect(calls.filter(([, q]) => Object.keys(q).length === 1 && q.uid)).toHaveLength(0);
    expect(calls.filter(([, q]) => q.size && !q.envelope)).toHaveLength(0);
    expect(calls.filter(([, q]) => q.envelope && !q.internalDate && !q.source)).toHaveLength(0);
    const trees = calls.filter(([, q]) => q.bodyStructure && !q.source);
    expect(trees).toHaveLength(1);
    const largeUids = batch.creates.filter((c) => c.useFingerprintV2).map((c) => parseRef(c.locator.ref).uid);
    expect(trees[0]![0]).toBe(`${Math.min(...largeUids)}:${Math.max(...largeUids)}`);
    expect(largeUids).not.toContain(parseRef(small.locator.ref).uid);
    expect(sectionFetches.some(([uids]) => typeof uids === "string" && /[:,]/.test(uids))).toBe(true);
    expect(sectionFetches.some(([, q]) => (q.bodyParts?.length ?? 0) > 1)).toBe(true);
    for (const [id, source] of sources) {
      const created = batch.creates.find((change) => change.raw?.includes(`Subject: ${id}`));
      expect(created?.useFingerprintV2).toBe(true);
      expect(created?.structure).toBeDefined();
      const slim = await normalizeMime(created!.raw!);
      const full = await normalizeMime(source);
      expect(slim.textBody).toBe(full.textBody);
      expect(slim.htmlBody).toBe(full.htmlBody);
      expect(slim.calendar).toEqual(full.calendar);
      // Deferred files have an estimated size and no digest until opened. Their locator and
      // display metadata, and every field of an already-fetched part, must agree.
      const attachmentList = (parts: typeof full.attachments) => parts.map((part) => {
        if (part.filename !== "agenda.pdf" && part.filename !== "meeting.eml") return part;
        const { sizeBytes, contentSha256, bytesOnDemand, ...metadata } = part;
        return metadata;
      });
      const attachments = created!.attachments!;
      expect(attachmentList(attachments), id).toEqual(attachmentList(full.attachments));
      if (id === "calendar_with_file") {
        expect(invitationWithoutEvent({ headers: slim.headers, attachments: [] })).toBe(true);
        expect(invitationWithoutEvent({ headers: slim.headers, attachments })).toBe(false);
      }
      const structure = created!.structure!;
      const located = locateSections(source, structure);
      expect(located.ok, `${id}: ${located.ok ? "ok" : located.why}`).toBe(true);
      const nestedRfc822 = (section: string): boolean => (enumerateSections(structure) ?? []).some((entry) =>
        entry.kind === "rfc822" && section.startsWith(`${entry.section}.`));
      const wanted = new Set((enumerateSections(structure) ?? []).filter(({ section, node, kind }) => {
        const type = node.type.toLowerCase();
        return kind === "leaf" && !nestedRfc822(section) && node.disposition?.type.toLowerCase() !== "attachment"
          && node.params.name === undefined && type !== "message/rfc822"
          && (type.startsWith("text/") || type === "message/delivery-status" || type === "message/disposition-notification");
      }).map(({ section }) => section));
      const parts = located.ok ? located.sections.filter(({ section }) => wanted.has(section)).map(({ section, node, start, end }) => ({
        section, contentType: node.type, raw: source.subarray(start, end),
      })) : [];
      const headerEnd = source.indexOf(Buffer.from("\r\n\r\n"));
      const expected = messageFingerprintV2({ headersRaw: source.subarray(0, headerEnd + 4), structure, parts });
      expect(created!.fingerprintV2).toBe(expected);
    }
  });

  it("proves an fp2 slim row from its full source", async () => {
    const cfg = greenmailConfig();
    adapter = new ImapAdapter(cfg, { capabilityOverrides: { condstore: false } });
    await adapter.connect();
    const c = await raw(cfg);
    const boundary = "proof-mixed";
    const attachment = Buffer.alloc(1_100_000, 0x41).toString("base64");
    await c.append("INBOX", Buffer.from([
      "Message-ID: <fp2-proof@x>", "From: sender@x.example", "To: reader@x.example", "Subject: fp2-proof",
      "Date: Thu, 03 Dec 2026 10:00:00 +0000", `Content-Type: multipart/mixed; boundary=\"${boundary}\"`, "",
      `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "", "proof body", `--${boundary}`,
      "Content-Type: application/octet-stream", "Content-Disposition: attachment; filename=large.bin", "Content-Transfer-Encoding: base64", "", attachment,
      `--${boundary}--`, "",
    ].join("\r\n")));
    await c.logout();
    const batch = await adapter.changesSince(emptyCursor());
    const created = batch.creates.find((change) => change.raw?.includes("Message-ID: <fp2-proof@x>"))!;
    expect(created.fingerprintV2).toEqual(expect.any(String));
    const ask: LetterAsk = {
      key: "proof", messageIdHeader: "fp2-proof@x", dedupKey: `fp2:${created.fingerprintV2}`,
      legacy: { messageIdHeader: "fp2-proof@x", bodyHash: "", subject: "", fromAddress: "" },
    };
    const result = await adapter.findLetters("INBOX", [ask]);
    expect(result.k).toBe("read");
    if (result.k === "read") expect(result.verdicts.get("proof")).toMatchObject({ k: "found" });
  });
});
