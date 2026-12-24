import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "@playwright/test";

/**
 * A PAGE OF STATES, SERVED SO THAT THE BROWSER READS IT ONCE. A states page is one document with its whole
 * bundle and every sheet inside, five megabytes that a browser compiles again for each state it is asked
 * for. Here the large blocks are files of their own on a loopback port, and one page walks the states, so
 * the second state on is drawn in a third of the time. Nothing leaves the machine.
 */
export interface StatesDoor {
  /** The address the page answers at, with any query. */
  origin: string;
  /** One page for many states: each load starts with nothing the one before it stored. */
  walk(browser: Browser): Promise<Page>;
  close(): Promise<void>;
}

const LARGE = 5_000;

export async function statesDoor(html: string): Promise<StatesDoor> {
  const files = new Map<string, { type: string; body: string }>();
  const file = (type: string, end: string, body: string): string => {
    const at = `/block-${files.size}.${end}`;
    files.set(at, { type, body });
    return at;
  };
  const page = html
    .replace(/<script([^>]*)>([\s\S]*?)<\/script>/g, (whole, attrs: string, body: string) =>
      body.length < LARGE ? whole : `<script${attrs} src="${file("text/javascript", "js", body)}"></script>`)
    .replace(/<style[^>]*>([\s\S]*?)<\/style>/g, (whole, body: string) =>
      body.length < LARGE ? whole : `<link rel="stylesheet" href="${file("text/css", "css", body)}">`);
  const server = createServer((req, res) => {
    const block = files.get(req.url ?? "");
    res.writeHead(200, {
      "content-type": `${block?.type ?? "text/html"}; charset=utf-8`, "cache-control": block ? "max-age=3600" : "no-store",
    });
    res.end(block?.body ?? page);
  });
  await new Promise<void>((ready) => { server.listen(0, "127.0.0.1", ready); });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async walk(browser) {
      const one = await browser.newPage();
      // A letter's own frame has no storage to clear, and says so by throwing.
      await one.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* a sandboxed frame */ } });
      return one;
    },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => { done(); }); }),
  };
}
