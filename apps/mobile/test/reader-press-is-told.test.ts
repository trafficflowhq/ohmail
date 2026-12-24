/**
 * A phone that reads a mailbox another install organizes says so at connect, by the organizer's name where it is known.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { readingAtConnectSaid, sayReadingAtConnect } from "../src/engine/organizer-session";
import { readingAtConnectLine } from "../src/ui/standalone-form";

const HOLDER = "zorin-9950";

describe("at connect, a mailbox another install organizes is said to be read here", () => {
  it("names the organizer, or says another install without inventing a name", () => {
    expect(readingAtConnectLine({ name: HOLDER })).toBe(Copy.readingAtConnect(HOLDER));
    expect(readingAtConnectLine({ name: " " })).toBe(Copy.readingAtConnectUnknown);
    expect(Copy.readingAtConnect(HOLDER)).toContain("This phone reads this mailbox");
  });

  it("the notice stands until dismissed or a later connect is not refused to a holder", () => {
    sayReadingAtConnect({ name: HOLDER });
    expect(readingAtConnectSaid()).toEqual({ name: HOLDER });
    sayReadingAtConnect(null);
    expect(readingAtConnectSaid()).toBeNull();
  });

});
