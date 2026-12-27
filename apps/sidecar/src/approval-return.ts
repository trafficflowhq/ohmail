import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

export interface ApprovalReturn {
  readonly destination: string;
  arm(id: string, expiresIn: number): void;
  code?: string;
  close(): void;
}

/** A separate loopback listener per request. Never serve the engine or accept a redirect target. */
export async function openApprovalReturn(): Promise<ApprovalReturn | null> {
  const path = "/" + randomBytes(16).toString("hex");
  let request: string | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let host = "";
  const server = createServer({ requestTimeout: 5000, maxHeaderSize: 8192 }, (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("connection", "close");
    const prefix = path + "/" + request + "?code=";
    const code = req.url?.slice(prefix.length);
    if (!request || req.method !== "GET" || req.headers.host !== host || !req.url?.startsWith(prefix) ||
        !code || !/^\d{6}$/.test(code)) {
      res.writeHead(404).end();
      return;
    }
    const location = "https://ohmail.app/approve?request=" + request + "#returned";
    result.code = code;
    request = undefined;
    res.on("finish", result.close);
    res.writeHead(303, { location }).end();
  });
  server.unref();
  const port = await new Promise<number | null>((resolve) => {
    server.on("error", () => resolve(null));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address && typeof address !== "string" ? address.port : null);
    });
  });
  if (!port) { server.close(); return null; }
  host = "127.0.0.1:" + port;
  const result: ApprovalReturn = {
    destination: port + path,
    arm(id, expiresIn) {
      request = id;
      clearTimeout(timer);
      timer = setTimeout(result.close, expiresIn * 1000);
      timer.unref();
    },
    close() {
      request = undefined;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    },
  };
  timer = setTimeout(result.close, 300_000);
  timer.unref();
  return result;
}
