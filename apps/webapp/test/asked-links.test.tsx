/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { MessageBody } from "@ohmail/letter-body";
import { LinkWarningPathContext, linkWarningFrom } from "@ohmail/letter-body/link-warning";

/**
 * THE ASK BEFORE A MARKED LINK OPENS, AS THE DOCUMENT ANSWERS IT: every letter the component draws —
 * prose, text-only with a reason, the folded text — hands its prose links to the same ask, and on a
 * page with the app's own warning route the anchor leads THERE from the first paint, not to nothing.
 * Mutations: `useAskPage` answering null while `hosted` is given (the effect's early return) → the
 * hosted letters' anchors carry no href and a press does nothing; `MessageBody` giving `askPage` to
 * only some of its `<BodyText>` calls → a text-only letter's street address stays plain text.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void | unknown>) => Promise<void> }).act;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}
afterEach(async () => { await unmount(); });

type Props = React.ComponentProps<typeof MessageBody>;

/** One letter, mounted; `warned` puts it on a page that has the app's own warning route. */
async function render(props: Omit<Props, "owner">, warned = true): Promise<HTMLDivElement> {
  await unmount();
  const letter = <MessageBody {...props} owner={null} />;
  host = document.createElement("div");
  host.className = "msg-body";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(warned ? <LinkWarningPathContext.Provider value="/link-warning">{letter}</LinkWarningPathContext.Provider> : letter);
  });
  return host;
}

/** The address a warning page's fragment carries, as the warning page itself reads it. */
function askedOf(a: HTMLAnchorElement): { url: string | null; lang: "en" | "de" } {
  const href = a.getAttribute("href") ?? "";
  return linkWarningFrom(href.slice(href.indexOf("#")));
}

const LETTER = `<p>Sign in again at <a href="https://accounts.example.net/login">https://bank.example/secure</a>.</p>`;

describe("a marked link on a page with the warning route", () => {
  it("a prose letter's link leads to the warning page, and its fragment carries the address", async () => {
    const el = await render({ text: "fallback", html: LETTER });
    const a = el.querySelector<HTMLAnchorElement>("a.msg-link");
    expect(a, "the marked link did not render").not.toBeNull();
    const href = a!.getAttribute("href");
    expect(href?.startsWith("/link-warning#"), `the anchor leads nowhere: ${href}`).toBe(true);
    expect(askedOf(a!).url).toBe("https://accounts.example.net/login");
  });

  it("without the route the same link holds an object URL of the ask page, as today", async () => {
    const made: string[] = [];
    const urlStatics = URL as unknown as Record<string, unknown>;
    const had = { create: urlStatics.createObjectURL, revoke: urlStatics.revokeObjectURL };
    urlStatics.createObjectURL = (blob: Blob): string => {
      expect(blob.type).toBe("text/html;charset=utf-8");
      made.push(`blob:https://app.example.test/${made.length}`);
      return made.at(-1)!;
    };
    urlStatics.revokeObjectURL = () => {};
    try {
      const el = await render({ text: "fallback", html: LETTER }, false);
      const a = el.querySelector<HTMLAnchorElement>("a.msg-link");
      expect(a, "the marked link did not render").not.toBeNull();
      expect(made).toHaveLength(1);
      expect(a!.getAttribute("href")).toBe(made[0]);
      // Unmount before the stubs go: the held page is released with the last holder.
      await unmount();
    } finally {
      urlStatics.createObjectURL = had.create;
      urlStatics.revokeObjectURL = had.revoke;
    }
  });

  it("a text-only letter on a phone makes the street address a link that asks first, and a number keeps tel:", async () => {
    const root0 = document.documentElement;
    const had = { touch: root0.dataset.touch, device: root0.dataset.device };
    root0.dataset.touch = "1";
    root0.dataset.device = "phone";
    try {
      const el = await render({ text: "I live at Zypressenstrasse 85, 8004 Zürich. Call 044 555 12 12.", html: null });
      const links = [...el.querySelectorAll<HTMLAnchorElement>("a")];
      const place = links.find((a) => a.textContent?.includes("Zypressenstrasse"));
      expect(place, "the address stayed plain text on the web").toBeDefined();
      expect(place!.getAttribute("href")?.startsWith("/link-warning#")).toBe(true);
      expect(askedOf(place!).url).toBe("https://www.openstreetmap.org/search?query=Zypressenstrasse+85%2C+8004+Z%C3%BCrich");
      const call = links.find((a) => a.textContent?.includes("044 555 12 12"));
      expect(call?.getAttribute("href"), "a telephone number stopped calling").toBe("tel:0445551212");
    } finally {
      if (had.touch === undefined) delete root0.dataset.touch;
      else root0.dataset.touch = had.touch;
      if (had.device === undefined) delete root0.dataset.device;
      else root0.dataset.device = had.device;
    }
  });
});

/**
 * A FORMATTED LETTER IS READ PIECE BY PIECE: `+49 30 5550 1234<b>56</b>` is one number to the eye and
 * two pieces of text to the renderer, and each piece used to be judged alone — the cut number called,
 * the amount beside its currency called. A number is judged with the words beside its piece: digits that go on
 * there or a currency make it no number, a plain word does not; a break or the paragraph's edge is nothing. Mutations: `renderInline` not handing the neighbours to
 * `contactRuns` → the two cut letters call again; `contactRuns` linking into a neighbour anyway →
 * the same; a break counting as a neighbour → the line's number stops calling.
 */
describe("a telephone number beside the pieces of a formatted letter", () => {
  /** Render one letter under a finger: the phone stamps touch on the root, as the shell does. */
  async function underAFinger(props: Omit<Props, "owner">): Promise<HTMLDivElement> {
    const root0 = document.documentElement;
    const had = { touch: root0.dataset.touch, device: root0.dataset.device };
    root0.dataset.touch = "1";
    root0.dataset.device = "phone";
    try {
      return await render(props);
    } finally {
      if (had.touch === undefined) delete root0.dataset.touch;
      else root0.dataset.touch = had.touch;
      if (had.device === undefined) delete root0.dataset.device;
      else root0.dataset.device = had.device;
    }
  }

  const calls = (el: HTMLElement): HTMLAnchorElement[] =>
    [...el.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => (a.getAttribute("href") ?? "").startsWith("tel:"));

  it("leaves a number that goes on in the next piece as text", async () => {
    const el = await underAFinger({ text: "fallback", html: "<p>Phone +49 30 5550 1234<b>56</b></p>" });
    expect(calls(el), "a number cut by the piece boundary became a call").toEqual([]);
    expect(el.textContent).toContain("Phone +49 30 5550 123456");
  });

  it("calls no sum whose currency stands in the next piece", async () => {
    const el = await underAFinger({ text: "fallback", html: "<p>Total +41 500 000 000 <b>CHF</b></p>" });
    expect(calls(el), "a sum beside its currency became a call").toEqual([]);
    expect(el.textContent).toContain("Total +41 500 000 000 CHF");
  });

  it("links a number that ends at its line, though words follow on the next", async () => {
    const el = await underAFinger({ text: "fallback", html: "<p>+49 30 5550 123456<br>Next line</p>" });
    expect(calls(el).map((a) => a.getAttribute("href"))).toEqual(["tel:+49305550123456"]);
  });

  it.each([
    ["a bold label before it", "<p><b>Phone</b> +49 30 5550 123456</p>"],
    ["the number itself in bold", "<p>Phone: <b>+49 30 5550 123456</b></p>"],
    ["a link behind it", '<p>Call +49 30 5550 123456 <a href="https://example.test/office">the office</a></p>'],
  ])("links a whole number with %s", async (_, html) => {
    const el = await underAFinger({ text: "fallback", html });
    expect(calls(el).map((a) => a.getAttribute("href"))).toEqual(["tel:+49305550123456"]);
  });

  it.each([
    ["it goes on behind its own bold piece", "<p>Phone <b>+49 30 5550 1234</b>56</p>"],
    ["its currency stands behind its own bold piece", "<p>Total <b>+41 500 000 000</b> CHF</p>"],
    ["it goes on past a blank between two pieces", "<p>Phone <b>+49 30 5550 1234</b> <i>56</i></p>"],
    ["it goes on past an unbreakable blank", "<p>Phone <b>+49 30 5550 1234</b>&nbsp;<i>56</i></p>"],
    ["its currency stands past a blank", "<p>Total <b>+41 500 000 000</b> <i>CHF</i></p>"],
    ["its currency stands before a blank", "<p><b>CHF</b> <i>+41 500 000 000</i></p>"],
    ["it goes on behind a slash", "<p>Phone +49 30 5550 1234 <b>/ 56</b></p>"],
    ["it goes on in brackets", "<p>Phone +49 30 5550 1234 <b>(56)</b></p>"],
    ["it goes on two pieces deep", "<p>Phone <b><i>+49 30 5550 1234</i></b><i><b>56</b></i></p>"],
  ])("calls nothing where %s", async (_, html) => {
    expect(calls(await underAFinger({ text: "fallback", html }))).toEqual([]);
  });

  it("still links the number when no worded piece stands beside it", async () => {
    const el = await underAFinger({ text: "fallback", html: "<p>Phone +49 30 5550 123456</p>" });
    expect(calls(el).map((a) => a.getAttribute("href"))).toEqual(["tel:+49305550123456"]);
  });

  it("links the street of a long paged letter on its first page, asking as in a short one", async () => {
    const el = await underAFinger({
      text: `I live at Zypressenstrasse 85, 8004 Zürich. Call 044 555 12 12.\n${"word ".repeat(14_000)}`,
      html: null,
    });
    const links = [...el.querySelectorAll<HTMLAnchorElement>("a")];
    const place = links.find((a) => a.textContent?.includes("Zypressenstrasse"));
    expect(place, "the street stayed inert on the paged letter").toBeDefined();
    expect(place!.getAttribute("href")?.startsWith("/link-warning#")).toBe(true);
    expect(askedOf(place!).url).toBe("https://www.openstreetmap.org/search?query=Zypressenstrasse+85%2C+8004+Z%C3%BCrich");
    const call = links.find((a) => a.getAttribute("href") === "tel:0445551212");
    expect(call, "the number on the paged letter stopped calling").toBeDefined();
  });
});