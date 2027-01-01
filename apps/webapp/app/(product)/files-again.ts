import { ASK_AGAIN_MS } from "../load-again";

type BuildFile = HTMLScriptElement | HTMLLinkElement;
type Ask = { before: BuildFile[]; asked: number };

/**
 * THE FILES THE DOCUMENT ITSELF NAMES ARE ASKED FOR AGAIN TOO. A laptop that changes its network while the page opens
 * loses every one still on its way: without a stylesheet the whole app stood there undesigned, without a program file it
 * stayed an empty page, and nothing said so. `loadAgain` and `chunk-styles` look after what code asks for later; this runs
 * in the document, before any of it, so it may use nothing from outside itself.
 *
 * What failed before this line could listen leaves only traces. A stylesheet has no readable rule then. A program file
 * says nothing at all, so those that stayed silent are counted against the parts that arrived: too few, and all the
 * silent ones are fetched once more. The module loader takes a part it has already for read, and its own file comes
 * after this line in the document.
 *
 * A file the document only fetched ahead (`rel="preload"`) and that broke off is lost under its name: Safari hands the
 * failure to everyone who asks for it until the next reload, Chromium to the first. So it is asked for under another
 * name, also where nobody asked yet: the code that wants that part later finds it there.
 */
export function watchBuildFiles(waits: readonly number[], folder: string): void {
  const heard = new WeakSet<EventTarget>();
  const arrived = new Set<string>();
  const asks = new WeakMap<EventTarget, Ask>();
  const nonce = document.currentScript?.nonce;
  let broke = false;

  function ours(node: unknown): node is BuildFile {
    const script = node instanceof HTMLScriptElement;
    if (!script && !(node instanceof HTMLLinkElement && node.rel === "stylesheet")) return false;
    // What code asked for has its own way back.
    if (script ? node.noModule || node.dataset.webpack !== undefined : node.dataset.again !== undefined) return false;
    return (script ? node.src : node.href).startsWith(location.origin + folder);
  }

  function fetchedAhead(): HTMLLinkElement[] {
    return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="script"]'))
      .filter((link) => link.href.startsWith(location.origin + folder));
  }

  function otherName(address: string): string {
    const url = new URL(address);
    url.searchParams.set("again", "1");
    return url.href;
  }

  function online(then: () => void): void {
    if (navigator.onLine !== false) return then();
    const back = () => {
      clearTimeout(limit);
      window.removeEventListener("online", back);
      then();
    };
    const limit = setTimeout(back, 20_000);
    window.addEventListener("online", back);
  }

  function askAgain(file: BuildFile): void {
    broke = true;
    const { before, asked } = asks.get(file) ?? { before: [], asked: 0 };
    setTimeout(() => online(() => {
      const next = document.createElement(file.localName) as BuildFile;
      for (const { name, value } of Array.from(file.attributes)) next.setAttribute(name, value);
      if (file.nonce) next.nonce = file.nonce;
      if (next instanceof HTMLScriptElement && fetchedAhead().some((link) => link.href === next.src)) next.src = otherName(next.src);
      asks.set(next, { before: [...before, file], asked: asked + 1 });
      file.replaceWith(next);
    }), waits[asked]);
  }

  /** A part that was only fetched ahead, run now: it stands ready for the code that asks for it. */
  function bring(link: HTMLLinkElement): void {
    setTimeout(() => online(() => {
      if (arrived.has(link.href)) return;
      const part = document.createElement("script");
      if (nonce) part.nonce = nonce;
      part.src = otherName(link.href);
      document.head.append(part);
    }), waits[0]);
  }

  /** Whoever waits at one that was replaced hears how it ended. */
  function passOn(file: EventTarget, outcome: "load" | "error"): void {
    asks.get(file)?.before.forEach((one) => one.dispatchEvent(new Event(outcome)));
  }

  window.addEventListener("error", (event) => {
    const file = event.target;
    if (file instanceof HTMLLinkElement && fetchedAhead().includes(file)) {
      broke = true;
      if (document.readyState === "complete") bring(file);
    }
    if (!ours(file)) return;
    heard.add(file);
    if ((asks.get(file)?.asked ?? 0) >= waits.length) return passOn(file, "error");
    event.stopImmediatePropagation();
    askAgain(file);
  }, true);
  document.addEventListener("load", (event) => {
    if (!event.target) return;
    heard.add(event.target);
    arrived.add((event.target as HTMLScriptElement).src || (event.target as HTMLLinkElement).href);
    passOn(event.target, "load");
  }, true);

  document.querySelectorAll("link").forEach((link) => {
    if (!ours(link) || !link.sheet) return;
    let rules = 0;
    try { rules = link.sheet.cssRules.length; } catch { /* unreadable: it broke off */ }
    if (rules === 0) askAgain(link);
  });

  const parts = (window as { webpackChunk_N_E?: unknown[] }).webpackChunk_N_E?.length ?? 0;
  const early = Array.from(document.scripts).filter(ours);
  window.addEventListener("load", () => {
    const silent = early.filter((script) => !heard.has(script));
    if (silent.length > parts) silent.forEach(askAgain);
    if (!broke) return;
    const named = Array.from(document.scripts).filter(ours).flatMap((script) => [script.src, otherName(script.src)]);
    fetchedAhead().filter((link) => !arrived.has(link.href) && !named.includes(link.href) && !named.includes(otherName(link.href))).forEach(bring);
  });
}

/** The line itself, for the head of every product page. */
export function buildFilesScript(): string {
  return `(${watchBuildFiles.toString()})(${JSON.stringify(ASK_AGAIN_MS)},"/_next/static/");`;
}
