import { describe, expect, it } from "vitest";
import { CALENDAR_ROUTE, continuationOf } from "../app/(product)/login/continuation";

describe("calendar entry", () => {
  it("names the calendar continuation used by the landing sign-in link", () => {
    expect(continuationOf("cal")).toBe(CALENDAR_ROUTE);
  });
});
