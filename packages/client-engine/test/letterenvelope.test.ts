import { expect, it } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import { narrowOlderBody } from "../src/session-body.js";

const adapterFor = (payload: unknown) =>
  new HttpAdapter({ baseUrl: "https://fixture.invalid", fetch: async () => Response.json(payload) });

it("rejects an array answer as a broken transport, not a blank letter", async () => {
  await expect(adapterFor([]).fetchBody("m")).rejects.toThrow("not an object");
});

it("rejects a bare boolean answer as a broken transport, not a blank letter", async () => {
  await expect(adapterFor(false).fetchBody("m")).rejects.toThrow("not an object");
});

it("narrows an empty object to the exact empty defaults on both paths", async () => {
  const defaults = {
    text: "",
    html: null,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  };
  expect(await adapterFor({}).fetchBody("m")).toStrictEqual(defaults);
  expect(narrowOlderBody({})).toStrictEqual({ ...defaults, kind: "ok", withheld: null });
});