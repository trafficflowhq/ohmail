import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { calendarInviteeSuggestions } from "../../src/calendar/invitee-suggestions.js";

// Same book mock as the sister test; the real matcher runs on it.
const { book } = vi.hoisted(() => ({
  book: [
    {
      address: "anna.west@example.test",
      name: "Anna West",
      count: 7,
      lastAt: 7,
      evidence: "we_wrote" as const,
    },
    {
      address: "annabel.hill@example.test",
      name: "Annabel Hill",
      count: 6,
      lastAt: 6,
      evidence: "we_wrote" as const,
    },
    {
      address: "alex.ann@example.test",
      name: "Alex Ann",
      count: 5,
      lastAt: 5,
      evidence: "we_wrote" as const,
    },
    {
      address: "clara.ann@example.test",
      name: "Clara Ann",
      count: 4,
      lastAt: 4,
      evidence: "we_wrote" as const,
    },
    {
      address: "anne.king@example.test",
      name: "Anne King",
      count: 3,
      lastAt: 3,
      evidence: "we_wrote" as const,
    },
    {
      address: "annie.day@example.test",
      name: "Annie Day",
      count: 2,
      lastAt: 2,
      evidence: "we_wrote" as const,
    },
    {
      address: "ann.reed@example.test",
      name: "Ann Reed",
      count: 1,
      lastAt: 1,
      evidence: "we_wrote" as const,
    },
    {
      address: "i\u0307kbal@example.invalid",
      name: "İkbal Yılmaz",
      count: 1,
      lastAt: 1,
      evidence: "we_wrote" as const,
    },
    {
      address: "ikbal@example.invalid",
      name: "Ikbal West",
      count: 1,
      lastAt: 1,
      evidence: "we_wrote" as const,
    },
  ],
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/client-engine")>()),
  addressBook: () => book,
}));

const reader = {} as EntityReader;
// The fourth argument predates the fix; vitest passes it to the old function, which ignores it.
const suggest = calendarInviteeSuggestions as (
  r: EntityReader,
  t: string,
  x: readonly string[],
  m?: string,
) => { name: string }[];
const names = (typed: string, mode?: string) => suggest(reader, typed, [], mode).map((person) => person.name);

describe("quick guest rank", () => {
  it("picks the exact first-word person when partial matches rank above", () => {
    expect(names("Ann", "quick")).toEqual(["Ann Reed"]);
    expect(names("Anna", "quick")).toEqual(["Anna West"]);
    expect(names("  ", "quick")).toEqual([]);
    expect(names("Zed", "quick")).toEqual([]);
  });

  it("keeps the picker list of six unchanged for three-argument calls", () => {
    expect(names("Ann")).toEqual([
      "Anna West",
      "Annabel Hill",
      "Alex Ann",
      "Clara Ann",
      "Anne King",
      "Annie Day",
    ]);
  });
});

it("keeps the two guest addresses distinct in the picker", () => {
  expect(names("ikbal@example.invalid")).toEqual(["Ikbal West"]);
  expect(names("i\u0307kbal@example.invalid")).toEqual(["İkbal Yılmaz"]);
});
