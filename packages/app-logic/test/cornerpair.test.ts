import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const book = "https://meet.example/room";

describe("corner quotation marks around a destination", () => {
  it("peels the black corner bracket with its period", () => {
    expect(proseDestination(`${book}」.`, "「")).toBe(book);
  });

  it("peels the white corner bracket with its period", () => {
    expect(proseDestination(`${book}』.`, "『")).toBe(book);
  });

  it("keeps a trailing 」 with no opener", () => {
    expect(proseDestination(`${book}」`)).toBe(`${book}」`);
  });
});
