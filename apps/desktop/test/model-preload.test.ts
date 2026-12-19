/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";

it("leaves the local model form out of the desktop shell until it is needed", async () => {
  const evaluated = vi.fn();
  vi.doMock("../src/AiProviderForm.js", async (original) => {
    evaluated();
    return original();
  });
  try {
    await import("../src/DesktopGate.js");
    expect(evaluated).not.toHaveBeenCalled();
    const { AiProviderForm } = await import("../src/DesktopAiSettings.js");
    await AiProviderForm.preload();
    expect(evaluated).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock("../src/AiProviderForm.js");
  }
}, 30_000);
