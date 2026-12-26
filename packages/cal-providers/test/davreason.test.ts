import { describe, expect, it } from "vitest";
import { errorConditions } from "../src/caldav/multistatus.js";

/**
 * A DAV error body named why a change failed, however the server wrote its bytes: the condition
 * reader must see the same words in a marked byte order as in plain UTF-8.
 */
const XML = `<error xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><c:max-resource-size/></error>`;

function utf16leWithMark(xml: string): Buffer {
  return Buffer.from("\uFEFF" + xml, "utf16le");
}

describe("errorConditions reads a marked byte order", () => {
  it("names the size condition in a UTF-16 answer with a byte order mark", () => {
    expect(errorConditions(utf16leWithMark(XML))).toEqual(["max-resource-size"]);
  });

  it("names the data condition in the other byte order, mark and all", () => {
    const xml = `<error xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><c:valid-calendar-data/></error>`;
    expect(errorConditions(new Uint8Array(utf16leWithMark(xml).swap16()))).toEqual(["valid-calendar-data"]);
  });

  it("still names the size condition in plain UTF-8", () => {
    expect(errorConditions(new TextEncoder().encode(XML))).toEqual(["max-resource-size"]);
  });
});
