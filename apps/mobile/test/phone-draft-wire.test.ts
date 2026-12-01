import { describe, expect, it, vi } from "vitest";
import * as composer from "../src/net/consent";

const session = (fetch: (url: string, init?: unknown) => Promise<Response>, standalone = false) => ({
  fetch, standalone, profile: { origin: "https://mail.example.test", apiBase: "https://mail.example.test/api" },
});

describe("Draft from text on the phone", () => {
  it.each([
    { text: "Notes", mailboxId: "studio" },
    { text: "Ask where I should enter the verification code", inReplyToMessageId: "sign-in-mail" },
  ])("uses the paired draft door with one purchase key for $text", async (input) => {
    const fetch = vi.fn(async (_url: string, _init?: unknown) => new Response(JSON.stringify({ draftId: "written", body: "Draft words." })));
    const wire = composer.phoneDraftWire(session(fetch));
    if (wire === "none" || wire.fromText === "none") throw new Error("Expected a drafter");
    expect(await wire.fromText(input, "one-press")).toEqual({ draftId: "written" });
    expect(await wire.read("written")).toEqual({ body: "Draft words." });
    expect(fetch.mock.calls).toEqual([
      ["https://mail.example.test/api/drafts/from-text", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "one-press" },
        body: JSON.stringify(input),
      }],
      ["https://mail.example.test/api/drafts/written", undefined],
    ]);
  });

  it("lets go of the row a purchase wrote once its words stand in the letter", async () => {
    const fetch = vi.fn(async (_url: string, _init?: unknown) => new Response(null, { status: 204 }));
    const wire = composer.phoneDraftWire(session(fetch));
    if (wire === "none" || !wire.discard) throw new Error("Expected a drafter that lets go of its row");
    await wire.discard("written");
    expect(fetch.mock.calls).toEqual([["https://mail.example.test/api/drafts/written", { method: "DELETE" }]]);
  });

  it("keeps the stored-draft API for a caller without an open composer", async () => {
    const fetch = vi.fn(async (_url: string, _init?: unknown) => new Response(JSON.stringify({ draftId: "written" })));
    const wire = composer.phoneDraftWire(session(fetch));
    if (wire === "none" || wire.fromText === "none") throw new Error("Expected a drafter");
    expect(await wire.fromText({ text: "Notes", mailboxId: "studio" }, "one-press"))
      .toEqual({ draftId: "written" });
    expect(fetch.mock.calls).toEqual([["https://mail.example.test/api/drafts/from-text", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "one-press" },
      body: JSON.stringify({ text: "Notes", mailboxId: "studio" }),
    }]]);
  });

  it("returns the open composer's proposal without creating another draft", async () => {
    const proposal = { mailboxId: "studio", subject: "Plans", body: "Draft words.", html: null, rationale: "Grounded in notes" };
    const fetch = vi.fn(async (_url: string, init?: unknown) => {
      const body = JSON.parse(String((init as RequestInit | undefined)?.body));
      return Response.json(body.proposalOnly ? { proposal } : { draftId: "another-draft" });
    });
    const wire = composer.phoneDraftWire(session(fetch));
    if (wire === "none" || wire.fromText === "none") throw new Error("Expected a drafter");
    expect(await wire.fromText({ text: "Notes", mailboxId: "studio", proposalOnly: true }, "one-press"))
      .toMatchObject({ proposal });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("offers no draft purchase on a standalone phone or when the account turned it off", () => {
    const fetch = vi.fn();
    expect(composer.phoneDraftWire(session(fetch, true))).toBe("none");
    expect(composer.phoneDraftWire(session(fetch), false)).toBe("none");
    expect(fetch).not.toHaveBeenCalled();
  });
});
