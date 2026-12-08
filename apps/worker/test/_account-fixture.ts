import { createServer, type Server } from "node:http";

export function fakePlane(): { server: Server; url: () => string; parked: Set<string>; close: () => Promise<void> } {
  const parked = new Set<string>();
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const accountId = (JSON.parse(raw || "{}") as { accountId?: string }).accountId ?? "";
      const closed = parked.has(accountId);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        entitlements: {
          mailboxLimit: closed ? 0 : null, canAddMailbox: !closed, aiEnabled: !closed,
          syncEnabled: !closed, storageBytesLimit: null, reason: closed ? "canceled" : "active",
        },
        balance: 0, setupCredits: { remaining: 0, expiresAt: null },
        storageUsedBytes: 0, invoiceGranted: false, manageUrl: null,
        lifecycle: closed
          ? { state: "closed", closedReason: "trial_ended", trialEndsAt: null, graceUntil: null,
              closedAt: new Date(Date.UTC(2026, 8, 1)).toISOString(), erasureAt: new Date(Date.UTC(2026, 9, 1)).toISOString(),
              erasedAt: null, formerlyPaid: false }
          : { state: "active", closedReason: null, trialEndsAt: null, graceUntil: null,
              closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid: false },
      }));
    });
  });
  return {
    server, parked,
    url: () => {
      const a = server.address();
      if (a === null || typeof a === "string") throw new Error("the fake plane has no port");
      return `http://127.0.0.1:${a.port}`;
    },
    close: () => new Promise((r) => { server.close(() => { r(); }); }),
  };
}

export async function waitFor(cond: () => boolean | Promise<boolean>, ms: number, label: string): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await cond()) return;
    if (Date.now() - start >= ms) throw new Error(`timed out after ${ms}ms waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
