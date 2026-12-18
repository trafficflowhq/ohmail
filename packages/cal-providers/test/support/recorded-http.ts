import type { HttpResponse } from "../../src/request/index.js";
export function recorded(url: string, body: unknown): HttpResponse {
  return {
    url,
    status: 200,
    body: new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)),
    header: () => null,
    hops: 0,
    arrived: true,
    location: null,
  };
}
