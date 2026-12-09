import net from "node:net";
import { expect, it, vi } from "vitest";
import { ImapAdapter } from "../../src/adapters/imap.js";
import { greenmailConfig } from "./_imapenv.js";

it("enables TCP no-delay on the connected IMAP socket", async () => {
  const told = vi.spyOn(net.Socket.prototype, "setNoDelay");
  const adapter = new ImapAdapter(greenmailConfig());
  try {
    await adapter.connect();
    const socket = (adapter as unknown as { client: { socket: net.Socket } }).client.socket;
    expect(socket).toBeInstanceOf(net.Socket);
    const calls = told.mock.calls.filter((_, i) => told.mock.contexts[i] === socket);
    expect(calls.at(-1)).toEqual([true]);
  } finally {
    told.mockRestore();
    await adapter.close();
  }
});
