import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

it("calls a labelled number written whole with the international prefix", () => {
  expect(contactRuns("Tel: 0041445550123")).toEqual([
    { at: 5, text: "0041445550123", kind: "phone", href: "tel:+41445550123" },
  ]);
});

it("calls a labelled number with a zero group behind the prefix", () => {
  expect(contactRuns("Tel: 0049 (0)30 5550 1234")).toEqual([
    { at: 5, text: "0049 (0)30 5550 1234", kind: "phone", href: "tel:+493055501234" },
  ]);
});

it("leaves a prefixed number without a call label alone", () => {
  expect(contactRuns("Order 0041445550123")).toEqual([]);
});