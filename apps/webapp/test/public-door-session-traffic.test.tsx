/** @vitest-environment jsdom */
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { Providers } from "../app/(product)/providers";
import { claimsSession } from "../app/session-gate";
import messages from "../messages/en.json";

const router = { push: vi.fn(), replace: vi.fn() };

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  document.cookie = "tf_owner=; Path=/; Max-Age=0";
  document.cookie = "tf_csrf=; Path=/; Max-Age=0";
  document.cookie = "tf_family=; Path=/; Max-Age=0";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pages = {
  login: async () => (await import("../app/(product)/login/page")).default({}),
  join: async () => (await import("../app/(product)/join/page")).default({}),
  setup: async () => (await import("../app/(product)/setup/page")).default(),
};

async function traffic(
  render: () => ReactElement | Promise<ReactElement>,
  cookie = "",
  afterLogin?: () => ReactElement | Promise<ReactElement>,
) {
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const paths: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), window.location.href).pathname;
    paths.push(path);
    if (path === "/api/hello") return Response.json({ product: "ohmail", flavor: "managed", needsSetup: false });
    if (afterLogin && path === "/api/auth/session") {
      return Response.json({
        scope: "enrollment",
        familyId: "join-family",
        user: { accountId: "acct_join", email: "", displayName: "Casey" },
      });
    }
    return Response.json({ error: { code: "unauthorized" } }, { status: path.endsWith("refresh") ? 403 : 401 });
  }));

  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const navigate = async (page: ReactElement) => act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
          <Providers sessionClaimed={claimsSession(cookie)}>{page}</Providers>
        </NextIntlClientProvider>,
      );
    });
    await navigate(await render());
    if (afterLogin) {
      // The login response sets these readable cookies and an HTTP-only session, with no account marker.
      document.cookie = "tf_csrf=join-cookie; Path=/";
      document.cookie = "tf_family=join-family; Path=/";
      await navigate(await afterLogin());
    }
    return { content: container.textContent, authPaths: paths.filter((path) => path.endsWith("/auth/session") || path.endsWith("/auth/refresh")) };
  } finally {
    await act(async () => root.unmount());
  }
}

it.each(Object.entries(pages))("opens a fresh %s page without asking for a session", async (_name, render) => {
  expect((await traffic(render)).authPaths).toEqual([]);
});

it.each(Object.entries(pages))("checks for a resumable session on %s", async (_name, render) => {
  expect((await traffic(render, "__Host-tf_resume=1")).authPaths).toContain("/api/auth/session");
});

it("checks for a sign-in made after the document opened", async () => {
  document.cookie = "tf_owner=acct_recent";
  const render = pages.setup;
  expect((await traffic(render)).authPaths).toContain("/api/auth/session");
});


it("continues to factor enrollment after signing in from a fresh login page", async () => {
  const { authPaths, content } = await traffic(pages.login, "", pages.join);
  expect(authPaths).toEqual(["/api/auth/session"]);
  expect(content).toContain(messages.join.factorApp);
});
