import { expect, it } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";

const adapterFor = (payload: unknown) =>
  new HttpAdapter({ baseUrl: "https://fixture.invalid", fetch: async () => Response.json(payload) });

it("keeps the letters around a null row, in server order", async () => {
  const adapter = adapterFor({
    items: [{ messageId: "b", text: "two" }, null, { messageId: "a", text: "one" }],
  });
  const rows = await adapter.fetchBodies(["a", "b"]);
  expect(rows.map((row) => [row.messageId, row.text])).toEqual([["b", "two"], ["a", "one"]]);
});

it("narrows a null page to an empty list", async () => {
  const adapter = adapterFor(null);
  expect(await adapter.fetchBodies(["a", "b"])).toEqual([]);
});

it("drops a repeat of an id that carries no body", async () => {
  const adapter = adapterFor({
    items: [{ messageId: "a", text: "words" }, { messageId: "a" }, { messageId: "b", text: "" }],
  });
  const rows = await adapter.fetchBodies(["a", "b"]);
  expect(rows.map((row) => [row.messageId, row.text])).toEqual([["a", "words"], ["b", ""]]);
});