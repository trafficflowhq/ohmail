import { expect, it, vi } from "vitest";
import { HttpAdapter, OhmailEngine } from "@ohmail/client-engine";
import { makeDispatch } from "../apps/server/src/handler.js";
import { loadSettings } from "../apps/server/src/settings.js";
import { MANAGED_ENV, PROCESS_DOOR } from "../apps/server/test/_envs.js";

it("carries the wait for a limited manual pull through the client without claiming a check", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
  try {
    const dispatch = makeDispatch({
      routes: [], bodyMaxBytes: 1024, closeUndrained: true, logger: { error() {}, warn() {} },
      buildDeps: () => { throw new Error("a refused pull reached the router"); },
      ingress: { ...loadSettings(MANAGED_ENV, PROCESS_DOOR).network.ingress!, windowSeconds: 60, ordinary: 0 },
    });
    const replies: number[] = [];
    const adapter = new HttpAdapter({
      fetch: async (path, init) => {
        const response = await dispatch(new Request(new URL(path, "https://example.invalid"), init));
        replies.push(response.status);
        return response;
      },
    });
    const limited = vi.fn();
    const engine = new OhmailEngine({ adapter });
    expect(await engine.requestPull(undefined, limited)).toBeNull();
    expect(replies).toEqual([429]);
    expect(limited).toHaveBeenCalledWith(60_000);
  } finally {
    now.mockRestore();
  }
});
