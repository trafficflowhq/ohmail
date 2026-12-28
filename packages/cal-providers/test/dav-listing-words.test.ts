/**
 * A home whose first successful block carries a blank name and an empty zone id, with the real ones
 * in a later successful block; a second calendar whose ignored name sits in a failing block before
 * two successful ones.
 */
import { describe, expect, it, vi } from "vitest";
import { askDiscovery, type Session } from "../src/caldav/ask.js";
import { readMultistatus } from "../src/caldav/multistatus.js";
import { calendarsOf } from "../src/caldav/report.js";

vi.mock("../src/caldav/ask.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/caldav/ask.js")>()),
  askDiscovery: vi.fn(),
}));

const HOME = "https://dav.example.test/home/";
const PRINCIPAL = "https://dav.example.test/principals/person/";
const session = { deps: {}, hosts: {} } as unknown as Session;

const OK = "HTTP/1.1 200 OK";
const LOST = "HTTP/1.1 404 Not Found";

const base =
  `<propstat><prop><resourcetype><collection/><c:calendar/></resourcetype><current-user-privilege-set/></prop>` +
  `<status>${OK}</status></propstat>`;

const block = (status: string, name: string, zone?: string): string =>
  `<propstat><prop><displayname>${name}</displayname>` +
  (zone === undefined ? "" : `<c:calendar-timezone-id>${zone}</c:calendar-timezone-id>`) +
  `</prop><status>${status}</status></propstat>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      `<response><href>/home/0/</href>${base}` +
      block(OK, "   ", "") +
      block(OK, "Work", "Europe/Zurich") +
      `</response>` +
      `<response><href>/home/1/</href>${base}` +
      block(LOST, "Ignored") +
      block(OK, "Sport") +
      block(OK, "Later") +
      `</response>` +
      `</multistatus>`,
  ),
);

const listing = async () => {
  if (!parsed.ok) throw new Error(parsed.reason);
  vi.mocked(askDiscovery).mockResolvedValue({
    ok: true,
    url: HOME,
    answer: parsed.value,
    retryAfterMs: null,
  });
  const found = await calendarsOf(session, HOME, PRINCIPAL);
  if (!found.ok) throw new Error(found.reason);
  return found.calendars;
};

describe("a listing whose first successful block is blank", () => {
  it("takes the name and the zone from a later successful block", async () => {
    const calendars = await listing();
    expect(calendars[0]?.name).toBe("Work");
    expect(calendars[0]?.zone).toBe("Europe/Zurich");
  });

  it("ignores a name in a failing block and keeps the first successful one", async () => {
    const calendars = await listing();
    expect(calendars[1]?.name).toBe("Sport");
    expect(calendars[1]?.zone).toBeNull();
  });
});
