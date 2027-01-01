// @vitest-environment jsdom
/**
 * A WORD IS ASKED ON A BUSY PAGE TOO. The question is drawn behind the keys, so that typing stays light. Where the page
 * is drawn again and again (mail arriving, letters being filed), such a drawing is started over each time and never
 * ends: the field said the word, and under it stood the whole mailbox.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { memo, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";

vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: 0,
    offset: 0,
    storeLength: 0,
    hitAt: () => null,
    result: null,
    paint: { shown: [], shownExact: [] },
    store: {
      walker: { atEnd: () => true, atBound: () => true },
      rev: 0,
      ready: null,
      passState: "idle",
      available: true,
      retry: () => {},
      question: 0,
      askedText: { current: null },
    },
  }),
}));
vi.mock("../../src/search/store-pass.js", () => ({ useStoreWindow: () => ({ win: {}, want: () => {} }) }));
vi.mock("../../src/search/keys.js", () => ({ useSearchKeys: () => {} }));

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
let news: ReturnType<typeof setInterval> | undefined;
let type: (words: string) => void;
let enter: () => boolean;

/** One row of results: drawn only for another question, and not for nothing. */
const Row = memo(function Row({ text }: { text: string }) {
  const until = performance.now() + 4;
  while (performance.now() < until);
  return <i>{text}</i>;
});

function Page({ busy }: { busy: { draw: () => void } }) {
  const [query, setQuery] = useState("");
  const [, draw] = useState(0);
  busy.draw = () => draw((n) => n + 1);
  const model = useSearchList({
    engine: {} as OhmailEngine,
    scope: false,
    searchBy: "words",
    query,
    onExit: "none",
    onQuery: setQuery,
    onOpen: () => {},
    boxRef: { current: null },
    scrollerRef: { current: null },
    t: (key: string) => key,
  });
  type = setQuery;
  enter = model.submit;
  return (
    <>
      <output>{model.text}</output>
      {Array.from({ length: 12 }, (_, i) => (
        <Row key={i} text={model.text} />
      ))}
    </>
  );
}

beforeEach(async () => {
  const busy = { draw: () => {} };
  render(<Page busy={busy} />);
  env.IS_REACT_ACT_ENVIRONMENT = false;
  news = setInterval(() => flushSync(busy.draw), 6);
  await pause(30);
});
afterEach(() => {
  clearInterval(news);
  env.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup();
});

const asked = () => screen.getByRole("status").textContent;

describe("a word typed while the page is drawn again and again", () => {
  it("is asked once the keys rest", async () => {
    flushSync(() => type("cedar"));
    await vi.waitFor(() => expect(asked()).toBe("cedar"), { timeout: 1500, interval: 20 });
  });

  it("is asked at once on Enter, which opens nothing of the question before", () => {
    flushSync(() => type("cedar"));
    expect(asked()).toBe("");
    let only = false;
    flushSync(() => {
      only = enter();
    });
    expect(asked()).toBe("cedar");
    expect(only, "the press was for the question").toBe(true);
  });

  it("leaves Enter to the hit that stands once its words are asked", async () => {
    clearInterval(news);
    flushSync(() => type("cedar"));
    await vi.waitFor(() => expect(asked()).toBe("cedar"));
    expect(enter()).toBe(false);
  });
});
