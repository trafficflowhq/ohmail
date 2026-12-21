/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { en } from "../../../test/support/web-catalogues.js";
import { message, ROSTER } from "../../../test/support/web-mail-fixtures.js";
import { BearerManager } from "../src/bearer.js";
import { HostGate } from "../src/HostGate.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.location.hash = "";
  vi.unstubAllGlobals();
});

it.each([200, 401])("sends Yes once through the paired computer when it answers %i", async (status) => {
  const letter = message("planning", { threadId: null });
  letter.invitation = {
    method: "REQUEST",
    uid: letter.id,
    recurrenceId: "",
    sequence: 0,
    start: "20270915",
    startsAt: null,
    organizer: letter.from.address,
    invitedAddress: ROSTER[0]!.address,
    answer: null,
    answeredAt: null,
  };
  const { id, accountId, updatedAt } = letter;
  const posts: RequestInit[] = [];
  vi.stubGlobal("fetch", async () => {
    throw new Error("The paired page must use its bearer.");
  });
  const bearer = new BearerManager({
    storage: localStorage,
    fetchImpl: async (url, init) => {
      const path = url.split("?")[0];
      if (path === "/sync/snapshot")
        return Response.json(
          {
            asOfSeq: 1,
            nextCursor: null,
            window: { days: 90, minRows: 500 },
            changes: [{ seq: 1, id, type: "message", op: "create", entity: letter, updatedAt }],
          },
          { headers: { "x-ohmail-mirror-account": accountId } },
        );
      if (path === "/mailboxes") return Response.json({ items: ROSTER });
      if (path === `/messages/${id}/body`) return Response.json({ text: "Planning", html: null });
      if (path === "/auth/refresh")
        return Response.json({ tokens: { accessToken: "new", refreshToken: "renewed" } });
      if (path === `/messages/${id}/invitation/answer`) {
        posts.push(init as RequestInit);
        return status === 401
          ? Response.json({ error: { code: "unauthorized" } }, { status })
          : Response.json({ status: "sent", answer: "accepted", answeredAt: updatedAt });
      }
      return Response.json({
        items: [],
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "1",
        hasMore: false,
        serverTime: updatedAt,
      });
    },
  });
  bearer.adopt({ accessToken: "fixture", refreshToken: "fixture" }, { fresh: true });
  window.location.hash = `#/ohbox/m/${id}`;
  render(
    <NextIntlClientProvider locale="en" messages={en as never} timeZone="UTC">
      <ThemeProvider storageKey={null}>
        <ToastHost>
          <HostGate bearer={bearer} />
        </ToastHost>
      </ThemeProvider>
    </NextIntlClientProvider>,
  );
  const yes = await screen.findByRole("button", { name: "Yes" }, { timeout: 5000 });
  await act(async () => {
    yes.click();
    yes.click();
  });
  expect(posts).toHaveLength(1);
  const post = posts[0]!;
  expect(post.method).toBe("POST");
  expect(JSON.parse(String(post.body))).toEqual({ answer: "accepted", basis: null });
  const headers = new Headers(post.headers);
  expect(headers.has("authorization")).toBe(true);
  expect(!!headers.get("Idempotency-Key")).toBe(true);
  expect(document.body.textContent).toContain(
    status === 401 ? "We couldn't confirm whether your reply was sent" : "Your reply was sent",
  );
});
