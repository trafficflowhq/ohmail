/**
 * A multiget answer whose propstat blocks name the same property with different statuses: a
 * temporary server failure must win over an earlier plain error, whatever the order of the blocks.
 */
import { describe, expect, it, vi } from "vitest";
import { ask, type Session } from "../src/caldav/ask.js";
import { readMultistatus } from "../src/caldav/multistatus.js";
import { fetchMembers } from "../src/caldav/report.js";

vi.mock("../src/caldav/ask.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/caldav/ask.js")>()),
  ask: vi.fn(),
}));

const HOME = "https://dav.example.test/home/";
const session = { deps: {}, hosts: {} } as unknown as Session;
const member = { kind: "changed", id: HOME + "a.ics", written: "/home/a.ics", tag: null } as const;

/** One response of one member with two blocks naming calendar-data: the first with `first`, the second with `second`. */
const answerWith = (first: number, second: number, secondProp: string) => {
  const parsed = readMultistatus(
    new TextEncoder().encode(
      `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
        `<response><href>/home/a.ics</href>` +
        `<propstat><prop><c:calendar-data/></prop><status>HTTP/1.1 ${first} Test</status></propstat>` +
        `<propstat><prop>${secondProp}</prop><status>HTTP/1.1 ${second} Test</status></propstat>` +
        `</response></multistatus>`,
    ),
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  vi.mocked(ask).mockResolvedValue({ ok: true, url: HOME, answer: parsed.value, retryAfterMs: 60000 });
};

describe("a multiget whose blocks give one property different statuses", () => {
  it("waits on the temporary failure when the plain error came first", async () => {
    answerWith(404, 503, "<c:calendar-data/>");
    const result = await fetchMembers(session, HOME, [member]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.found(member)).toEqual({ ok: false, reason: "throttled", retryAfterMs: 60000 });
  });

  it("waits on the temporary failure when it came first", async () => {
    answerWith(503, 404, "<c:calendar-data/>");
    const result = await fetchMembers(session, HOME, [member]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.found(member)).toEqual({ ok: false, reason: "throttled", retryAfterMs: 60000 });
  });

  it("reads the data when a later block answers it with success", async () => {
    answerWith(503, 200, "<c:calendar-data>OK</c:calendar-data>");
    const result = await fetchMembers(session, HOME, [member]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.found(member)).toEqual({ tag: null, text: "OK" });
  });
});
