/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScreenerJunk } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace, type Asked } from "./screener-world.js";

/**
 * A finished Junk search that found nothing speaks its verdict as a status, so a screen reader hears
 * "Nothing in Junk matches" arrive; while a mailbox has not been searched yet, it stays silent.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

/** A ready Junk with an empty folder, one mailbox window, and inert presses. */
function junkWith(mailboxes: ScreenerJunk["search"]["mailboxes"]): ScreenerJunk {
  return {
    supported: true,
    phase: "ready",
    items: [],
    visible: [],
    mailboxes,
    nextCursor: null,
    olderLoading: false,
    reload: () => {},
    loadOlder: () => {},
    bodyFor: () => ({ phase: "ready", text: "" }),
    openBody: () => {},
    rescue: () => {},
    rescuing: () => false,
    dismissRescue: () => {},
    search: {
      query: "ticket",
      setQuery: () => {},
      phase: "done",
      hits: [],
      localCount: 0,
      mailboxes,
      truncated: false,
      searchServer: () => {},
    },
  };
}

const mountJunk = (junk: ScreenerJunk) =>
  mountPlace(modelOf(asked, { spam: [] as never }), {
    at: "#/screener/spam",
    beside: { ...BESIDE, junk },
  });

describe("the finished empty search of Junk", () => {
  it("says its verdict as a status when every mailbox was searched", () => {
    mountJunk(junkWith([{ id: "mb-1", address: "me@home.example", window: "ok" }]));
    expect(screen.getByText("Nothing in Junk matches “ticket”.").closest('[role="status"]')).not.toBeNull();
  });

  it("stays silent about the match while a mailbox has not been searched", () => {
    mountJunk(
      junkWith([
        {
          id: "mb-2",
          address: "them@work.example",
          window: "pending",
        },
      ]),
    );
    expect(screen.queryByText(/matches “ticket”/)).toBeNull();
    expect(screen.getByText(/has not been searched yet/)).not.toBeNull();
  });
});
