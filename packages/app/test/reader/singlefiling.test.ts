/** @vitest-environment jsdom */
import type { MessageAction } from "@ohmail/app-logic/press/actions";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import type { Verbs } from "../../src/reader/actions/use-verbs.js";
import { letterKeys, type LetterKeyDoors, type PanelMenu } from "../../src/reader/keys.js";
import type { Text } from "../../src/text/index.js";

/** A translator that returns the key: the label is not what this test watches. */
const words = ((key: string) => key) as unknown as Text;

/** The open letter with a minimal seam: every verb and menu press lands in the log as [letter, action]. */
function fixture(state: "bubbled_up" | undefined, log: [string, string][]): LetterKeyDoors {
  const letter = { id: "first", triage: state === undefined ? undefined : { state } };
  const verbs = {
    moves: [],
    act: (action: MessageAction) => {
      log.push(["first", action]);
    },
  };
  return {
    letter: letter as unknown as EngineMessage,
    verbs: verbs as unknown as Verbs,
    menu: (which: PanelMenu): void => {
      log.push(["first", which]);
    },
    tagLabel: "Tags",
  };
}

function pick(bindings: readonly KeyBinding[], chord: string): KeyBinding {
  const found = bindings.find((b) => b.chord === chord);
  if (!found) throw new Error(`nothing binds ${chord}`);
  return found;
}

const down = (key: string, repeat = false) => new KeyboardEvent("keydown", { key, repeat });

describe("a held filing key acts once", () => {
  it("each filing key acts on the first press and not on its repeat", () => {
    const held: [string, string][] = [
      ["a", "later"],
      ["e", "aside"],
      ["b", "resurface"],
      ["t", "tag"],
    ];
    for (const [chord, action] of held) {
      const log: [string, string][] = [];
      const doors = fixture(undefined, log);
      pick(letterKeys(words, doors), chord).run(down(chord));
      pick(letterKeys(words, doors), chord).run(down(chord, true));
      expect(log, `the ${chord} key answers once`).toEqual([["first", action]]);
    }
  });

  it("a fresh b on a booked letter opens the chooser once and never books over it", () => {
    const log: [string, string][] = [];
    const doors = fixture("bubbled_up", log);
    pick(letterKeys(words, doors), "b").run(down("b"));
    pick(letterKeys(words, doors), "b").run(down("b", true));
    expect(log, "the chooser opens once, and no booking is made over it").toEqual([["first", "resurface"]]);
  });
});
