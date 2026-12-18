import { expect } from "vitest";
import { checkAgreement, recordProof } from "./support/proof-record.ts";
import { ICLOUD_CALDAV_PLACE, proofPlaceOf } from "../src/repeat-shapes.js";
import { suite } from "./support/night.ts";
import { client, collections } from "./support/night-dav.ts";
import {
  PROOF_CASES,
  agrees,
  caseText,
  keptAsWritten,
  serverStartLines,
  sha256,
  uidOf,
  utcText,
  type RecordedCase,
} from "./support/repeat-proof.ts";

export const repeats = suite("repeat-proof", (n) => {
  const recorded: RecordedCase[] = [];
  if (!n.fixture)
    n.record = () => {
      const local = n.profile === "caldav";
      const place = local
        ? proofPlaceOf("caldav", n.accounts.OHCAL_CALDAV_BENCH_URL.reveal())
        : ICLOUD_CALDAV_PLACE;
      if (!place) throw Error("missing proof place");
      recordProof(
        {
          server: local ? "bench" : "icloud",
          place,
          how: "Conditional create, expansion over the case window, stored rule and start read back, then removed.",
          cases: recorded,
        },
        process.env,
        undefined,
        n.accounts,
      );
    };
  let base: string;
  let c: ReturnType<typeof client> | undefined;
  return Object.fromEntries(
    PROOF_CASES.map((pc, index) => [
      pc.name,
      async () => {
        const uid = uidOf(pc);
        const text = caseText(pc, uid);
        let r: RecordedCase;
        if (!n.fixture) {
          c ??= client(n);
          if (!base) [base] = await collections(n, c, ["Pottery repeats"]);
          const member = new URL(uid.replace("@", "-at-") + ".ics", base).href;
          const put = await c.put(member, text, { onlyIfNew: true });
          expect(put.status).toBe(201);
          const expanded = await c.expand(base, utcText(pc.window.startMs), utcText(pc.window.endMs));
          const own = expanded.objects.find((o) => new URL(o.href).pathname === new URL(member).pathname);
          const lines = own?.data === undefined ? null : serverStartLines(own.data);
          const kept = await c.get(member);
          expect(kept.status).toBe(200);
          const keptLines = [
            ...kept.text.replace(/\r?\n[ \t]/g, "").matchAll(/^(RRULE|DTSTART)[;:].*$/gm),
          ].map((m) => m[0].trimEnd());
          expect([200, 204]).toContain((await c.delete(member)).status);
          r = {
            name: pc.name,
            shape: pc.shape,
            written: sha256(text),
            put: put.status,
            answered: lines === null ? "not answered" : "expand",
            status: expanded.status,
            server: lines ?? [],
            kept: keptLines,
          };
        } else {
          r = (await import("./support/fixtures/bench/repeat-proof.json")).default.cases[
            index
          ] as RecordedCase;
        }
        recorded.push(r);
        expect([r.name === pc.name, r.written === sha256(text), r.put, r.status, r.answered]).toEqual([
          true,
          true,
          201,
          207,
          "expand",
        ]);
        // The editor excludes ambiguous wall times. Those cases still exercise storage and expansion.
        if (pc.shape !== null) checkAgreement(n, pc.shape, agrees(pc, r));
        else {
          expect(keptAsWritten(text, r.kept)).toBe(true);
          expect(r.server.length).toBeGreaterThan(0);
        }
      },
    ]),
  );
});
