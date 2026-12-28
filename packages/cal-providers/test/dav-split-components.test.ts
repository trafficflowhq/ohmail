/**
 * A home whose server splits component sets across propstat siblings: one calendar lists tasks then
 * events, another events then tasks, both blocks successful; a third lists only tasks, its event
 * set answered 404. Only calendars with an event in some successful set stay.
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

/** One response: a successful base block, then one block per component set with its own status. */
const response = (href: string, displayname: string, sets: [string, string][]) =>
  `<response><href>${href}</href>` +
  `<propstat><prop><resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
  `<current-user-privilege-set/></prop><status>${OK}</status></propstat>` +
  sets
    .map(
      ([name, status]) =>
        `<propstat><prop><c:supported-calendar-component-set><c:comp name="${name}"/></c:supported-calendar-component-set>` +
        `</prop><status>${status}</status></propstat>`,
    )
    .join("") +
  `</response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "Cedar", [
        ["VTODO", OK],
        ["VEVENT", OK],
      ]) +
      response("/home/1/", "Oak", [
        ["VEVENT", OK],
        ["VTODO", OK],
      ]) +
      response("/home/2/", "Tasks", [
        ["VTODO", OK],
        ["VEVENT", "HTTP/1.1 404 Not Found"],
      ]) +
      `</multistatus>`,
  ),
);

describe("a server that lists component sets in separate blocks", () => {
  it("keeps each calendar whose event sits in any successful set, in the server's order", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars.map((cal) => cal.name)).toEqual(["Cedar", "Oak"]);
  });
});
