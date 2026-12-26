/**
 * A server that separates the three digits of a propstat status with tabs: `HTTP/1.1\t200\tOK` reads as
 * the plain 200 it is. Nothing else about a status is widened: a truncated one stays unreadable.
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

describe("a propstat status the server separates with tabs", () => {
  it("reads as the 200 it says, and its property counts", () => {
    const result = inventory("HTTP/1.1\t200\tOK");
    expect(result.ok, result.ok ? "" : `not read: ${result.reason}`).toBe(true);
    if (!result.ok) return;
    expect(propOf(result.value.responses[0]!, DAV, "getetag")?.text).toBe("v1");
  });

  it("an ordinary space-separated 200 keeps its property", () => {
    const result = inventory("HTTP/1.1 200 OK");
    expect(result.ok, result.ok ? "" : `not read: ${result.reason}`).toBe(true);
    if (!result.ok) return;
    expect(propOf(result.value.responses[0]!, DAV, "getetag")?.text).toBe("v1");
  });

  it("a truncated status stays unreadable, even with tabs", () => {
    const result = inventory("HTTP/1.1\t20");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("unreadable");
  });
});
