import { describe, expect, it } from "vitest";
import { BearerManager } from "../src/bearer.js";

function paired(...answers: Response[]) {
  const requests: { path: string; method: string; body: unknown; type: string | null }[] = [];
  const bearer = new BearerManager({
    storage: null,
    idb: null,
    fetchImpl: async (path, init) => {
      const { method = "GET", headers, body } = init as RequestInit;
      requests.push({
        path,
        method,
        body: path === "/auth/refresh" ? undefined : body,
        type: new Headers(headers).get("content-type"),
      });
      const answer = answers.shift();
      if (!answer) throw new Error("Unexpected request");
      return answer;
    },
  });
  return { bearer, requests };
}

const refused = () => Response.json({ error: { code: "method_not_allowed" } }, { status: 405 });
const words = "q=private+notes%26plans";

describe("private reads on the paired page", () => {
  it.each(["/search", "/trash/window/search", "/screener/junk/search", "/api/search/", "/img"])(
    "sends the encoded query only in the body on %s",
    async (path) => {
      const { bearer, requests } = paired(Response.json({}));
      await bearer.fetch(path + "?" + words);
      expect(requests).toEqual([
        { path, method: "POST", type: "application/json", body: JSON.stringify({ query: words }) },
      ]);
    },
  );

  it("moves a list into the body only when it has search words", async () => {
    const { bearer, requests } = paired(Response.json({}), Response.json({}));
    const list = "view=folder&folderId=files&cursor=next";
    await bearer.fetch("/messages?" + list);
    await bearer.fetch("/messages?" + list + "&" + words);
    expect(requests.map((r) => r.path)).toEqual(["/messages?" + list, "/messages"]);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ query: list + "&" + words }),
    });
  });

  it.each([
    ["/messages?view=trash&limit=20&", "/messages?view=trash&limit=20"],
    ["/search?", "/messages?view=all"],
    ["/trash/window/search?", "/trash/window"],
    ["/screener/junk/search?", "/screener/junk"],
  ])("narrows the older computer's list locally after a 405 on %s", async (url, list) => {
    const match = { subject: "Private notes&plans", to: [], cc: [] };
    const page = { items: [match, { ...match, subject: "Shopping" }], nextCursor: "more" };
    const { bearer, requests } = paired(refused(), Response.json(page));
    const response = await bearer.fetch(url + words);
    expect(requests.map((r) => [r.method, r.path])).toEqual([
      ["POST", url.split("?")[0]],
      ["GET", list],
    ]);
    expect(requests[1]?.body).toBeUndefined();
    expect(await response.json()).toMatchObject({ items: [match], nextCursor: "more" });
  });

  it("keeps the words out of the path when a 401 renews and replays the read", async () => {
    const { bearer, requests } = paired(
      new Response(null, { status: 401 }),
      Response.json({ tokens: { accessToken: "renewed", refreshToken: "next" } }),
      Response.json({}),
    );
    bearer.adopt({ accessToken: "initial", refreshToken: "first" });
    const response = await bearer.fetch("/search?" + words);
    expect(requests.map((r) => r.path)).toEqual(["/search", "/auth/refresh", "/search"]);
    expect(requests[0]).toMatchObject({ method: "POST", body: JSON.stringify({ query: words }) });
    expect(requests[2]).toEqual(requests[0]);
    expect(response.ok).toBe(true);
  });
});
