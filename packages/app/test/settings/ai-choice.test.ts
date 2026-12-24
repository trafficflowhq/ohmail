import { expect, it } from "vitest";
import { aiChoiceOver } from "../../src/settings/ai/choice.js";

/** A promise the test releases by hand, so reads and sets cross on the wire in the order the test says. */
function held<T>() {
  let release!: (value: T) => void;
  let refuse!: (why: Error) => void;
  const answer = new Promise<T>((yes, no) => {
    release = yes;
    refuse = no;
  });
  return { answer, release, refuse };
}

it("keeps the answer of a set over an older read that answers after it", async () => {
  const older = held<boolean>();
  const off = held<boolean>();
  const choice = aiChoiceOver({ read: () => older.answer, set: () => off.answer, model: async () => true });
  const asking = choice.door.read();
  const pressing = choice.door.set(false);
  off.release(false);
  await pressing;
  older.release(true);
  await asking;
  expect(choice.now().enabled).toBe(false);
});

it("counts a set as newer than a read begun while it was on its way, when the read answers first", async () => {
  const read = held<boolean>();
  const off = held<boolean>();
  const choice = aiChoiceOver({ read: () => read.answer, set: () => off.answer, model: async () => true });
  const pressing = choice.door.set(false);
  const asking = choice.door.read();
  read.release(true);
  await asking;
  off.release(false);
  await pressing;
  expect(choice.now().enabled).toBe(false);
});

it("counts a set as newer than a read begun while it was on its way, when the set answers first", async () => {
  const read = held<boolean>();
  const off = held<boolean>();
  const choice = aiChoiceOver({ read: () => read.answer, set: () => off.answer, model: async () => true });
  const pressing = choice.door.set(false);
  const asking = choice.door.read();
  off.release(false);
  await pressing;
  read.release(true);
  await asking;
  expect(choice.now().enabled).toBe(false);
});

it("lets the newer of two reads stand when the older one answers last", async () => {
  const older = held<boolean>();
  const newer = held<boolean>();
  let asks = 0;
  const choice = aiChoiceOver({
    read: () => (asks++ === 0 ? older.answer : newer.answer),
    set: async (next) => next,
    model: async () => true,
  });
  const first = choice.door.read();
  const second = choice.door.read();
  newer.release(true);
  await second;
  older.release(false);
  await first;
  expect(choice.now().enabled).toBe(true);
});

it("leaves the line as it was after a set that failed, and writes a later read", async () => {
  const first = held<boolean>();
  const failing = held<boolean>();
  const later = held<boolean>();
  let asks = 0;
  const choice = aiChoiceOver({
    read: () => (asks++ === 0 ? first.answer : later.answer),
    set: () => failing.answer,
    model: async () => true,
  });
  const asking = choice.door.read();
  first.release(true);
  await asking;
  const pressing = choice.door.set(false);
  failing.refuse(new Error("No"));
  await expect(pressing).rejects.toThrow("No");
  expect(choice.now().enabled).toBe(true);
  const again = choice.door.read();
  later.release(false);
  await again;
  expect(choice.now().enabled).toBe(false);
});

it("writes the model's answer from its own read, whatever the switch's reads do", async () => {
  const flag = held<boolean>();
  const model = held<boolean | null>();
  const choice = aiChoiceOver({
    read: () => flag.answer,
    set: async (next) => next,
    model: () => model.answer,
  });
  const askingModel = choice.door.model();
  const asking = choice.door.read();
  flag.release(false);
  await asking;
  model.release(true);
  await askingModel;
  expect(choice.now()).toEqual({ enabled: false, model: true });
});
