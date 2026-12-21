import { letterMatches, quickTerms } from "@ohmail/app-logic/lists/quick-find";

export interface LooseInit {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
}

type Send = (url: string, options: LooseInit) => Promise<Response>;
const BODY_READ =
  /^((?:https?:\/\/[^/?#]+)?\/(?:api\/)?)(search|trash\/window\/search|screener\/junk\/search|messages|img)\/?$/;

/** Older search routes need words to return rows. Ask for the corresponding list instead. */
function listPath(base: string, route: string, params: URLSearchParams): string {
  if (route === "search") {
    const page = new URLSearchParams({ view: "all" });
    for (const name of ["limit", "cursor"]) {
      const value = params.get(name);
      if (value) page.set(name, value);
    }
    return base + "messages?" + page;
  }
  params.delete("q");
  return base + route.replace(/\/search$/, "") + (params.size ? "?" + params : "");
}

async function narrow(response: Response, route: string, words: string): Promise<Response> {
  if (!response.ok) return response;
  const page = await response.json();
  const terms = quickTerms(words);
  // Trash and Junk windows have a sender and a subject, but no recipient lists.
  const items = page.items.filter((row: Parameters<typeof letterMatches>[0]) =>
    letterMatches({ ...row, to: row.to ?? [], cc: row.cc ?? [] }, terms),
  );
  if (route === "search") {
    return Response.json({ ...page, items, total: items.length, totalExact: !page.nextCursor });
  }
  if (route !== "messages") page.truncated = Boolean(page.nextCursor);
  return Response.json({ ...page, items });
}

/** Prepare once so a renewed request repeats the same body or the same wordless list. */
export function pairedRequest(url: string, options: LooseInit, send: Send): () => Promise<Response> {
  const split = url.indexOf("?");
  const match = split < 0 ? null : BODY_READ.exec(url.slice(0, split));
  if (!match || (options.method ?? "GET").toUpperCase() !== "GET") return () => send(url, options);

  const [path, base, route] = match;
  const query = url.slice(split + 1).split("#")[0];
  const params = new URLSearchParams(query);
  const words = params.get("q");
  if (route === "messages" && words === null) return () => send(url, options);

  const post = {
    ...options,
    method: "POST",
    headers: { ...options.headers, "content-type": "application/json" },
    body: JSON.stringify({ query }),
  };
  let list: string | undefined;
  return async () => {
    if (!list) {
      const response = await send(path, post);
      if (response.status !== 405 || route === "img" || words === null) return response;
      const refusal = await response
        .clone()
        .json()
        .catch(() => null);
      if (refusal?.error?.code !== "method_not_allowed") return response;
      list = listPath(base, route, params);
    }
    options.signal?.throwIfAborted();
    return narrow(await send(list, options), route, words ?? "");
  };
}
