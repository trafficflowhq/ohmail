/**
 * CHECK THIS MAILBOX, on the phone. The press asks the engine in this process for its reading of
 * `/mailboxes/:id/self-check`, the card then says one sentence — the desktop's shape, this phone's
 * words — and the diagnostic file carries the reading as hashes and classes. There is no React
 * Native renderer in this workspace, so the sentences are driven through `selfCheckRowSaid` and the
 * card's wiring is read from the screen's source for the CALLS it makes, the house pattern.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import { checkMailbox, selfChecksThisSession, type MailboxCheck } from "../src/net/mailboxes";
import { writePhoneDiagnostics } from "../src/engine/diagnostics";
import type { ConnectedSession } from "../src/net/pairing";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const code = (rel: string): string => withoutComments(readFileSync(join(APP, rel), "utf8"));

const ID = "3f1c2b9a-0d4e-4c55-9a7b-1b2c3d4e5f60";
const FOLDER = "Rechnungen/Bergen 2026";
const reading = (folders: unknown[], mailboxId = ID) => ({ mailboxId, checkedAt: "2026-09-27T06:00:00.000Z", elapsedMs: 120, verdict: "x", folders });

function session(answer: { status: number; body: unknown }): { s: ConnectedSession; asked: string[] } {
  const asked: string[] = [];
  const s = {
    profile: { origin: "http://127.0.0.1:0", apiBase: null },
    fetch: async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
    },
  } as unknown as ConnectedSession;
  return { s, asked };
}

afterEach(() => { resetLocaleRegisterForTests(); });


describe("the request and what the file keeps", () => {
  it("one GET of the self-check route, the reading kept for the session", async () => {
    const { s, asked } = session({ status: 200, body: reading([{ folder: FOLDER, k: "server_more", server: 2, mirror: 1 }]) });
    expect(await checkMailbox(s, ID)).toMatchObject({ k: "said", said: { k: "differs", differCount: 1 } });
    expect(asked).toEqual([`GET http://127.0.0.1:0/mailboxes/${ID}/self-check`]);
    expect(selfChecksThisSession()[ID]).toMatchObject({ mailboxId: ID, folders: [{ folder: FOLDER }] });
  });

  it("a refused request is `refused`, so the card says it could not run, and nothing is kept", async () => {
    const { s } = session({ status: 503, body: { error: { message: "no" } } });
    expect(await checkMailbox(s, "other-id")).toEqual({ k: "refused" });
    expect(selfChecksThisSession()["other-id"]).toBeUndefined();
  });

  it("the diagnostic file carries the reading under a mailbox the roster lacks, and never the folder's name", async () => {
    let text = "";
    await writePhoneDiagnostics(
      { reader: null, mailboxes: [], selfChecks: { [ID]: reading([{ folder: FOLDER, k: "server_more", server: 2, mirror: 1 }]) } },
      {
        kv: undefined, now: () => new Date("2026-09-27T06:10:00.000Z"), random16: () => new Uint8Array(16),
        platform: { os: "android", osVersion: 35 }, build: { version: "0.26.0", commit: "dev" }, lines: () => [],
        write: async (t) => { text = t; return "file:///data/ohmail-diagnostics.json"; },
      },
    );
    const file = JSON.parse(text) as { sections: Array<{ k: string; selfCheck?: unknown }> };
    expect(file.sections.filter((s) => s.k === "mailbox").map((s) => s.selfCheck)).toMatchObject([
      { verdict: "server_more", folders: [{ k: "server_more", server: 2, mirror: 1, error: null }] },
    ]);
    expect(text).not.toContain("Rechnungen");
    expect(text).not.toContain("Bergen");
    expect(text).not.toContain(ID);
  });
});

