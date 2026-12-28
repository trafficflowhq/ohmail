/** A handler that leaves before the gesture returns does not run: only still-registered handlers are asked. */
import { expect, test } from "vitest";
import { backHandlers } from "../web/src/cells";

test("a top handler that removes the middle one declines it from this gesture", () => {
  const log: string[] = [];
  const back = backHandlers();
  const pageOff = back.subscribe(() => {
    log.push("page");
    return true;
  });
  let middleOff: () => void = () => {};
  middleOff = back.subscribe(() => {
    log.push("middle");
    return true;
  });
  const topOff = back.subscribe(() => {
    log.push("top");
    middleOff();
    return false;
  });

  expect(back.took()).toBe(true);
  expect(log).toEqual(["top", "page"]);

  topOff();
  pageOff();
});

test("with the middle still subscribed, a top that declines lets the middle take", () => {
  const log: string[] = [];
  const back = backHandlers();
  const middleOff = back.subscribe(() => {
    log.push("middle");
    return true;
  });
  const topOff = back.subscribe(() => {
    log.push("top");
    return false;
  });

  expect(back.took()).toBe(true);
  expect(log).toEqual(["top", "middle"]);

  topOff();
  middleOff();
});