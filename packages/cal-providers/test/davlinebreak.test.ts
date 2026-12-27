/**
 * A server that wraps the propstat status line across a line break: `HTTP/1.1\n  200 OK` and
 * `HTTP/2 200\n OK` read as the plain 200 they are, and their property counts. Nothing else about a
 * status is widened: a truncated one stays unreadable.
 */
import { describe, expect, it } from "vitest";
import { DAV, propOf, readMultistatus } from "../src/caldav/multistatus.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const dav = (inner: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><multistatus xmlns="DAV:">${inner}</multistatus>`;
const member = (href: string, props: string, status: string): string =>
  `<response><href>${href}</href><propstat><prop>${props}</prop><status>${status}</status></propstat></response>`;

const inventory = (status: string) =>
  readMultistatus(bytes(dav(member("/c/a.ics", "<getetag>v1</getetag>", status))), undefined, "inventory");

describe("a propstat status the server wraps across a line break", () => {
  it("reads as the 200 it says, and its property counts", () => {
    const result = inventory("HTTP/1.1\n  200 OK");
    expect(result.ok, result.ok ? "" : `not read: ${result.reason}`).toBe(true);
    if (!result.ok) return;
    expect(propOf(result.value.responses[0]!, DAV, "getetag")?.text).toBe("v1");
  });

  it("the other wrap keeps the property too", () => {
    const result = inventory("HTTP/2 200\n OK");
    expect(result.ok, result.ok ? "" : `not read: ${result.reason}`).toBe(true);
    if (!result.ok) return;
    expect(propOf(result.value.responses[0]!, DAV, "getetag")?.text).toBe("v1");
  });

  it("a truncated status stays unreadable", () => {
    const result = inventory("HTTP/1.1\n 20");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("unreadable");
  });
});
