import { expect, it } from "vitest";
import { verifiedCallLink } from "../../src/calendar/call-link.js";

it("accepts an uppercase scheme and keeps the rest of the link as written", () => {
  expect(verifiedCallLink("HTTPS://meet.example/Room")).toBe("https://meet.example/Room");
  expect(verifiedCallLink("hTtPs://meet.example/Room")).toBe("https://meet.example/Room");
});

it("preserves mixed case in path, query and fragment", () => {
  expect(verifiedCallLink("HTTPS://meet.example/Room?Token=OpenNow#Zone=Upper")).toBe(
    "https://meet.example/Room?Token=OpenNow#Zone=Upper",
  );
});

it("keeps working for a lowercase scheme", () => {
  expect(verifiedCallLink("https://meet.example/Room")).toBe("https://meet.example/Room");
});

it("still refuses every rejected shape regardless of case", () => {
  expect(verifiedCallLink("")).toBeNull();
  expect(verifiedCallLink(null)).toBeNull();
  expect(verifiedCallLink(undefined)).toBeNull();
  expect(verifiedCallLink("http://meet.example/Room")).toBeNull();
  expect(verifiedCallLink("HTTPS://")).toBeNull();
  expect(verifiedCallLink("HTTPS:///meet.example")).toBeNull();
  expect(verifiedCallLink("HTTPS://meet.example/Room Space")).toBeNull();
  expect(verifiedCallLink("HTTPS://meet.example\\Room")).toBeNull();
  expect(verifiedCallLink("HTTPS://guest@meet.example/Room")).toBeNull();
});
