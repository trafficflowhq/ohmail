import { expect } from "vitest";
import { EVERY_WEB, journey, journeysOf, personWith, signedIn, type Guard } from "../bench/web.js";
import { wordsWithDot } from "../vocabulary/catalogue.js";
import { PEOPLE } from "../vocabulary/world.js";

export const GUARDS: Guard[] = [
  { title: "Trash opens at its own address", rows: [], surfaces: EVERY_WEB, needs: [] },
  { title: "The demo shows an empty Trash", rows: [], surfaces: ["W-d"], needs: [] },
];

const DELETED = { from: PEOPLE.ben, subject: "The old kiln booking", pile: "ohbox", deleted: true } as const;

journeysOf("trash", () => {
  journey(GUARDS[0]!, async (b) => {
    if (b.fixtures) {
      const { person } = await signedIn(b);
      await person.arrive("trash");
      await person.see("trash-region");
      return;
    }
    const { person, named } = await personWith(b, DELETED);
    await person.arrive("trash");
    await person.see("list-trash");
    await person.see("trash-letter", { named });
  });
  journey(GUARDS[1]!, async (b) => {
    const { person } = await signedIn(b);
    await person.arrive("trash");
    const text = await person.text("trash-region");
    expect(text.split("\n")).toContain(wordsWithDot("trash.emptyTitle", person.lang));
    expect(text).not.toContain(wordsWithDot("trash.unavailable", person.lang));
  });
});
