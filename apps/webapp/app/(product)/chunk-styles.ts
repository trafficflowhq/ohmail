"use client";

import { ASK_AGAIN_MS, pauseBeforeAsking } from "../load-again";

/**
 * A STYLESHEET ON ITS WAY HOLDS ONLY THE VIEW IT BELONGS TO. Next hands every stylesheet a code-split view brings to
 * React, and React draws nothing at all until it is there. The mailbox warms its other views while somebody already
 * writes: text put into a field then left it again until the stylesheet had come, and what was typed meanwhile began
 * in an empty field. Here the sheet is loaded beside React, in the place Next would give it, and the view's own code
 * is handed over once it is there. One the network broke off is asked for again in its place; one that keeps failing
 * lets the view through, as React does.
 *
 * The hook is Next's own and undocumented (`_N_E_STYLE_LOAD` in its app router): look for it again with a new Next.
 */
type StyleHost = { _N_E_STYLE_LOAD?: (href: string) => Promise<void> };

const loads = new Map<string, Promise<void>>();

/** While it carries an empty `data-again`, a sheet that fails is asked for once more: the page is not told that it failed. */
function askForSheet(href: string, seat: (link: HTMLLinkElement) => void, done: () => void, asked = 0): void {
  const wait = ASK_AGAIN_MS[asked];
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.dataset.precedence = "next";
  link.dataset.again = wait === undefined ? "last" : "";
  link.onload = done;
  link.onerror = () => {
    if (wait === undefined) done();
    else void pauseBeforeAsking(wait).then(() => askForSheet(href, (next) => link.replaceWith(next), done, asked + 1));
  };
  link.href = href;
  seat(link);
}

function loadChunkStyle(path: string): Promise<void> {
  const href = path + (process.env.NEXT_DEPLOYMENT_ID ? `?dpl=${process.env.NEXT_DEPLOYMENT_ID}` : "");
  let load = loads.get(href);
  if (!load) {
    load = new Promise((resolve) => {
      const placed = [
        ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][data-precedence="next"]'),
      ];
      // The page may have it already: a second link would move its rules behind every later sheet's.
      const address = new URL(href, document.baseURI).href;
      if (placed.some((link) => link.sheet && link.href === address)) return resolve();
      const last = placed[placed.length - 1];
      askForSheet(href, (link) => (last ? last.after(link) : document.head.append(link)), resolve);
    });
    loads.set(href, load);
  }
  return load;
}

// The build's module loader reads this at each call; Next's client has set its own by the time a page's code runs.
if (typeof window !== "undefined") (globalThis as StyleHost)._N_E_STYLE_LOAD = loadChunkStyle;
