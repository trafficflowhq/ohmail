/** A shared link with spaces around an address restores the address, not the spaces. */
import { describe, expect, it } from "vitest";
import { filtersFromLink, narrowingFromLink } from "../../src/search/link.js";
import { storeFiltersOf } from "../../src/search/facets.js";
import { filtersOf } from "../../src/search/question.js";

const quiet = () => "";
const padded = " Jo+team@example.test ";

describe("a link address with spaces around it", () => {
  it("restores the sender filter without the spaces", () => {
    const pressed = filtersFromLink({ sender: padded }, quiet);
    expect(storeFiltersOf(pressed)).toEqual({ sender: "Jo+team@example.test" });
    expect(pressed[0]).toMatchObject({ group: "from", label: "Jo+team@example.test" });
  });

  it("restores the person without the spaces", () => {
    const narrowing = narrowingFromLink({ who: padded, dir: "from" });
    expect(narrowing.person).toMatchObject({ address: "Jo+team@example.test", dir: "from" });
    expect(filtersOf(narrowing, "people")).toEqual({ sender: "Jo+team@example.test" });
  });

  it("treats an address of only spaces as absent, on the wire and in the filters", () => {
    const blank = "  ";
    const pressed = filtersFromLink({ sender: blank }, quiet);
    expect(pressed).toEqual([]);
    expect(storeFiltersOf(pressed)).toBeUndefined();
    const narrowing = narrowingFromLink({ who: blank, dir: "from", unread: "1" });
    expect(narrowing.person).toBeNull();
    expect(filtersOf(narrowing, "people")).toEqual({ unread: true });
  });

  it("keeps a quoted display name with its interior space", () => {
    const quoted = '"Jo Lee"@example.test';
    const narrowing = narrowingFromLink({ who: quoted, dir: "to" });
    expect(narrowing.person).toMatchObject({ address: quoted, dir: "to" });
    expect(filtersOf(narrowing, "people")).toEqual({ to: quoted });
  });
});
