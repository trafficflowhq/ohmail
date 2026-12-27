import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { conversationPeople } from "../../src/reader/conversation-people.js";

type Person = { name: string; address: string };

/** A letter's authors; a cast keeps the fixture minimal, as the sister voice test does. */
const person = (name: string, local: string): Person => ({
  name,
  address: `${local}@example.test`,
});

const letter = (from: Person, authors?: Person[]): EngineMessage =>
  ({ from, authors }) as unknown as EngineMessage;

const names = (messages: EngineMessage[], own: string[] = []) =>
  conversationPeople(messages, own).map((p) => p.name);

describe("conversationPeople counts every co-author, oldest voice first", () => {
  it("counts the second writer of a letter that names several authors", () => {
    const oak = person("Oak", "oak");
    const bee = person("Bee", "bee");
    const elm = person("Elm", "elm");
    const messages = [letter(oak, [oak, bee]), letter(elm)];
    expect(names(messages)).toEqual(["Oak", "Bee", "Elm"]);
  });

  it("keeps all five writers of two joint letters in order", () => {
    const oak = person("Oak", "oak");
    const bee = person("Bee", "bee");
    const elm = person("Elm", "elm");
    const ash = person("Ash", "ash");
    const ivy = person("Ivy", "ivy");
    const messages = [letter(oak, [oak, bee, elm, ash]), letter(ivy)];
    expect(names(messages)).toEqual(["Oak", "Bee", "Elm", "Ash", "Ivy"]);
  });

  it("excludes own addresses per author and keeps the latest raw address", () => {
    const oak = person("Oak", "oak");
    const bee = person("Bee", "bee");
    const elm = person("Elm", "elm");
    const messages = [letter(oak, [oak, bee, elm]), letter({ name: "", address: " BEE@EXAMPLE.test " })];
    const people = conversationPeople(messages, ["elm@example.test"]);
    expect(people.map((p) => p.name)).toEqual(["Oak", "Bee"]);
    expect(people[1]?.address).toBe(" BEE@EXAMPLE.test ");
  });
});
