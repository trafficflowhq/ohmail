"use client";

/**
 * A STYLESHEET ON ITS WAY HOLDS ONLY THE VIEW IT BELONGS TO. Next hands every stylesheet a code-split view brings to
 * React, and React draws nothing at all until it is there. The mailbox warms its other views while somebody already
 * writes: text put into a field then left it again until the stylesheet had come, and what was typed meanwhile began
 * in an empty field. Here the sheet is loaded beside React, in the place Next would give it, and the view's own code
 * is handed over once it is there. One that fails lets the view through, as React does.
 *
 * The hook is Next's own and undocumented (`_N_E_STYLE_LOAD` in its app router): look for it again with a new Next.
 */
type StyleHost = { _N_E_STYLE_LOAD?: (href: string) => Promise<void> };

const loads = new Map<string, Promise<void>>();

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
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.dataset.precedence = "next";
      link.onload = link.onerror = () => resolve();
      link.href = href;
      const last = placed[placed.length - 1];
      if (last) last.after(link);
      else document.head.append(link);
    });
    loads.set(href, load);
  }
  return load;
}

// The build's module loader reads this at each call; Next's client has set its own by the time a page's code runs.
if (typeof window !== "undefined") (globalThis as StyleHost)._N_E_STYLE_LOAD = loadChunkStyle;

export {};
