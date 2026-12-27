import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const LINE = "Phone (555) 010-0199";
const RUN = { at: 6, text: "(555) 010-0199", kind: "phone", href: "tel:5550100199" };

it("leaves the whole number and its extension as text, whatever case the marker wears", () => {
  expect(contactRuns(`${LINE} Ext. 23`), "Ext.").toEqual([]);
  expect(contactRuns(`${LINE} X${23}`), "X and digits").toEqual([]);
  expect(contactRuns(LINE, "", " ext. 23"), "ext. as the neighbour").toEqual([]);
});

it("keeps the plain number callable, and an ordinary extra word does not hide it", () => {
  expect(contactRuns(`${LINE} extra info`)).toEqual([RUN]);
  expect(contactRuns(LINE)).toEqual([RUN]);
});