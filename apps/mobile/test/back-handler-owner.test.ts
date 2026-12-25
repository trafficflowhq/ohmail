/** Back's handlers keep each registration its own, so the newest of a repeated function stays after its twin is released. */
import { expect, test } from "vitest";
import { backHandlers } from "../web/src/cells";

test("releasing one registration of a twice-subscribed function leaves the other", () => {
  const log: string[] = [];
  const firstOne = () => {
    log.push("first");
    return true;
  };
  const back = backHandlers();
  const firstOff = back.subscribe(firstOne);
  const middleOff = back.subscribe(() => {
    log.push("middle");
    return true;
  });
  const secondOff = back.subscribe(firstOne);

  firstOff();
  firstOff();
  expect(back.took()).toBe(true);
  expect(log).toEqual(["first"]);

  secondOff();
  log.length = 0;
  expect(back.took()).toBe(true);
  expect(log).toEqual(["middle"]);

  middleOff();
  expect(back.took()).toBe(false);
});

test("a newer handler that declines lets an older accepting one take", () => {
  const log: string[] = [];
  const back = backHandlers();
  const olderOff = back.subscribe(() => {
    log.push("older");
    return true;
  });
  const newerOff = back.subscribe(() => {
    log.push("newer");
    return false;
  });

  expect(back.took()).toBe(true);
  expect(log).toEqual(["newer", "older"]);

  olderOff();
  newerOff();
  expect(back.took()).toBe(false);
});