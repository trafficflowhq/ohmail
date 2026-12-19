import { expect, it, vi } from "vitest";

it("loads the link confirmation without evaluating the message renderer", async () => {
  const evaluated = vi.fn();
  vi.doMock("../../../packages/letter-body/src/MessageBody", async (original) => {
    evaluated();
    return original();
  });
  try {
    expect((await import("../src/LinkAsk.js")).LinkAsk).toBeTypeOf("function");
    expect(evaluated).not.toHaveBeenCalled();
    await import("@ohmail/letter-body");
    expect(evaluated).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock("../../../packages/letter-body/src/MessageBody");
  }
});
