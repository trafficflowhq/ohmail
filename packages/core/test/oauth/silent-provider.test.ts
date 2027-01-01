// @services: none — a server of its own on a free port
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exchangeAuthorizationCode,
  exchangeGoogleMailCode,
  OAuthExchangeFailedError,
  OAuthProviderUnavailableError,
  pollDeviceCodeOnce,
  refreshAccessToken,
  refreshGoogleAccessToken,
  requestDeviceCode,
  revokeGoogleToken,
  type FetchLike,
} from "../../src/index.js";

/** A sign-in provider that takes the connection and then says nothing ends the question as an outage, in time. */
const servers: Server[] = [];
const waits: number[] = [];

async function provider(answer: RequestListener): Promise<FetchLike> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    waits.push(ms);
    return real(150);
  });
  return (url, init) => fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init);
}
afterEach(async () => {
  vi.restoreAllMocks();
  waits.length = 0;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const google = { clientId: "client", clientSecret: "fixture", redirectUri: "https://app.example/back" };
const microsoft = { tenant: "common", clientId: "client" };
const questions: Array<[string, (fetch: FetchLike) => Promise<unknown>]> = [
  ["Google's code", (fetch) => exchangeGoogleMailCode({ ...google, code: "c", codeVerifier: "v", fetch })],
  ["Google's renewal", (fetch) => refreshGoogleAccessToken({ ...google, refreshToken: "r", fetch })],
  [
    "Microsoft's code",
    (fetch) =>
      exchangeAuthorizationCode({ ...microsoft, clientKind: "public", code: "c", codeVerifier: "v", redirectUri: google.redirectUri, fetch }),
  ],
  ["Microsoft's renewal", (fetch) => refreshAccessToken({ ...microsoft, clientKind: "public", refreshToken: "r", fetch })],
  ["Microsoft's device code", (fetch) => requestDeviceCode({ ...microsoft, fetch })],
  ["Microsoft's device poll", (fetch) => pollDeviceCodeOnce({ ...microsoft, deviceCode: "d", intervalMs: 5_000, fetch })],
];

describe("a provider that never answers", () => {
  it.each(questions)("%s", async (_name, ask) => {
    await expect(ask(await provider(() => undefined))).rejects.toBeInstanceOf(OAuthProviderUnavailableError);
    expect(waits).toEqual([30_000]);
  });

  describe.each([200, 400])("stopped half way through its answer, a %s", (status) => {
    it.each(questions)("%s", async (_name, ask) => {
      const half = await provider((_req, res) => {
        res.writeHead(status, { "content-type": "application/json", "content-length": "100" });
        res.write('{"error":');
      });
      await expect(ask(half)).rejects.toBeInstanceOf(OAuthProviderUnavailableError);
    });
  });

  it.each(questions.filter(([name]) => /code$/.test(name) && !name.includes("device")))(
    "a refusal that came whole is a refusal, though its words are no JSON: %s",
    async (_name, ask) => {
      const page = await provider((_req, res) => res.writeHead(400, { "content-type": "text/html" }).end("<h1>Bad request</h1>"));
      await expect(ask(page)).rejects.toBeInstanceOf(OAuthExchangeFailedError);
    },
  );

  it("Google's revoke says it failed, and the removal goes on", async () => {
    await expect(revokeGoogleToken({ token: "t", fetch: await provider(() => undefined) })).resolves.toBe("failed");
  });
});
