/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextProvider } from "@ohmail/app/text";
import { OWNER_COOKIE } from "@ohmail/app-logic/storage/owner-cookie";
import en from "../messages/en.json";
import de from "../messages/de.json";

/* The client refuses every call on a build with no server behind it, so the base is set before the module loads. */
process.env.NEXT_PUBLIC_API_BASE = "/api";

vi.mock("@ohmail/app/host", async (original) => ({
  ...(await original<typeof import("@ohmail/app/host")>()),
  confirmedAccountForScope: () => "acct-one",
}));
vi.mock("@ohmail/app/frame", async (original) => ({
  ...(await original<typeof import("@ohmail/app/frame")>()),
  useFrame: () => ({ host: { capabilities: { service } } }),
}));

const { account, bindApiOwner, forgetAccess } = await import("../app/api-client");
const { WEB_PANE_PARTS } = await import("../app/(product)/mailbox/pane-parts");
const { aiChoiceOf } = await import("../app/(product)/mailbox/ai-choice");

/**
 * The AI entry in the web's Settings list reads the account's budget the way Subscription and Settings › AI read it:
 * the month's credits never above the allowance.
 */
let service: "self" | "managed" = "managed";
const originalFetch = globalThis.fetch;
let aiCredits: unknown;

beforeEach(() => {
  forgetAccess();
  document.cookie = `${OWNER_COOKIE}=acct-one`;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ metered: true, access: "open", mailboxes: 2, canAddMailbox: true, aiCredits }), {
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  service = "managed";
  bindApiOwner(null);
  forgetAccess();
});

function Row() {
  const row = WEB_PANE_PARTS.useAiSummary?.();
  return <p>{row?.detail ?? "none"}</p>;
}

async function drawn(lang: "en" | "de") {
  await account.access();
  render(
    <TextProvider locale={lang} messages={lang === "en" ? en : de} timeZone="Europe/Zurich">
      <Row />
    </TextProvider>,
  );
}

describe("the AI entry in the Settings list", () => {
  it("says the month's credits capped at the allowance", async () => {
    aiCredits = { remaining: 18_885, total: 4_000, setup: { remaining: 12_000, expiresAt: "2027-02-01T12:00:00Z" } };
    await drawn("en");
    await waitFor(() => expect(screen.getByText("4,000 of 4,000 left")).toBeTruthy());
    expect(document.body.textContent).not.toContain("18,885");
  });

  it("says it in German", async () => {
    aiCredits = { remaining: 18_885, total: 4_000 };
    await drawn("de");
    await waitFor(() => expect(screen.getByText("Noch 4.000 von 4.000")).toBeTruthy());
    expect(document.body.textContent).not.toContain("18.885");
  });
});

it("shows the account's AI choice when there is no budget",async()=>{
  globalThis.fetch = async () => new Response(JSON.stringify({ metered:true, access:"open", aiEnabled:false }));
  await account.access();
  function Choice(){
    const row=WEB_PANE_PARTS.useAiSummary?.();
    return <p>{row?.value}</p>;
  }
  render(<TextProvider locale="en" messages={en} timeZone="UTC"><Choice/></TextProvider>);
  expect(screen.getByText("Off")).toBeTruthy();
});

it("says an own server's switch from the start and after a press on the page, never the constant of its access answer", async () => {
  service = "self";
  bindApiOwner("acct-one");
  let enabled = false;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (init?.method === "PATCH") enabled = true;
    return new Response(JSON.stringify(String(url).includes("/account/ai")
      ? { aiEnabled: enabled } : { metered: true, access: "open", aiEnabled: true }), { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  await account.access();
  function Own() {
    return <p role="note">{WEB_PANE_PARTS.useAiSummary?.()?.value ?? "none"}</p>;
  }
  render(<TextProvider locale="en" messages={en} timeZone="UTC"><Own /></TextProvider>);
  await waitFor(() => expect(screen.getByRole("note").textContent).toBe("Off"));
  await act(async () => void await aiChoiceOf("acct-one").door.set(true));
  expect(screen.getByRole("note").textContent).toBe("On");
});
