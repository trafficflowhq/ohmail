/** @vitest-environment jsdom */
/**
 * THE OVERALL OF A WHOLE THAT IS ONE MESSAGE: sync-overall reads the pill's plain fraction,
 * the way the trigger's counter does, and never the plural "messages" sentence for a single one.
 */
import { type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncActivity } from "../../src/frame/SyncActivity.js";
import { TextProvider } from "../../src/text/index.js";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import mailboxDe from "../../messages/mailboxes.de.json" with { type: "json" };
import mailboxEn from "../../messages/mailboxes.en.json" with { type: "json" };

const world = vi.hoisted(() => ({ total: 1 }));

vi.mock("@ohmail/app-logic/mail-state", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailState: () => ({
    state: { key: "importing", count: 0, total: world.total, settled: false, owed: false },
    mailboxes: [],
    importOver: new Map(),
    rosterFailed: false,
  }),
}));

vi.mock("../../src/frame/ActivityCard.js", () => ({
  ActivityCard: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock("../../src/frame/commands.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({
    host: { wires: {}, reads: {} },
    plan: { device: "desktop", pointer: "fine" },
  }),
}));

vi.mock("../../src/frame/sync-activity.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/sync-activity.js")>()),
  useActivitySnapshot: () => null,
  useSyncNotice: () => null,
  useCheckClock: () => undefined,
  useActivityTrigger: () => ({ trigger: null, open: false, close: () => undefined }),
}));

afterEach(cleanup);

function overall(locale: "en" | "de", total: number): string | null {
  world.total = total;
  const messages = locale === "en" ? { ...frameEn, ...mailboxEn } : { ...frameDe, ...mailboxDe };
  const { container } = render(
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      <SyncActivity header pull={{ available: true, pulling: false, pull: vi.fn() }} />
    </TextProvider>,
  );
  return container.querySelector(".sync-overall")?.textContent;
}

describe("the overall of one message loading", () => {
  it("reads the plain fraction in both languages when the whole is one", () => {
    expect(overall("en", 1)).toBe("0 of 1");
    expect(overall("de", 1)).toBe("0 von 1");
  });

  it("keeps the plural sentence for a larger whole", () => {
    expect(overall("en", 2)).toBe("0 of 2 messages");
    expect(overall("de", 2)).toBe("0 von 2 Nachrichten");
  });
});
