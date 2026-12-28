/** @vitest-environment jsdom */
// One go to Search per press: `/` and Mod+/ both reselect the question once; a held key's repeat selects no more.
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailKeys } from "../../src/mail/ground/MailKeys.js";

type Binding = {
  chord: string;
  inInput?: boolean;
  disabled?: boolean;
  run: (event: KeyboardEvent) => void;
};

const cap = vi.hoisted(() => ({ keys: [] as Binding[], go: vi.fn() }));
// A partial mock: the module's other exports stay; the listed ones are replaced.
const keep = vi.hoisted(
  () => async (load: () => Promise<Record<string, unknown>>, extra: Record<string, unknown>) => ({
    ...(await load()),
    ...extra,
  }),
);
vi.mock("@ohmail/app-logic/keys", (load) =>
  keep(load, {
    useKeyBindings: (bindings: readonly Binding[]) => void (cap.keys = [...bindings]),
    useEnabledBinding: () => null,
    useKeyPress: () => () => false,
  }),
);
vi.mock("../../src/frame/index.js", async (load) => {
  const { NONE } = await import("../../src/host/contract.js");
  return keep(load, {
    useFrame: () => ({
      route: { place: "search", stage: null, open: null, words: { q: "elm" } },
      plan: {},
      host: {
        device: { window: {} },
        features: { reader: NONE, places: { write: NONE, search: { rail: null }, ohbox: NONE } },
      },
      commands: { write: vi.fn(), go: cap.go },
    }),
    usePaletteOffers: () => {},
    useSignal: () => ({ width: 800, posture: "flat" }),
  });
});
vi.mock("../../src/text/index.js", (load) => keep(load, { useText: () => (word: string) => word }));
vi.mock("../../src/mail-state/account-display.js", (load) => keep(load, { useAccountDisplay: () => null }));
vi.mock("@ohmail/ui/theme", (load) => keep(load, { useOptionalTheme: () => null }));
vi.mock("../../src/write/index.js", (load) => keep(load, { useWriting: () => ({ replyTo: null }) }));

// Dispatch as the registry does: a binding runs only when not disabled.
function press(chord: string, repeat: boolean) {
  const binding = cap.keys.find((b) => b.chord === chord);
  expect(binding, `the key "${chord}" is bound`).toBeTruthy();
  if (!binding || binding.disabled) return;
  const event = { key: "/", ctrlKey: chord === "mod+/", repeat } as unknown as KeyboardEvent;
  binding.run(event);
}
const wanted = [{ place: "search", open: null, words: { q: "elm" } }, { selectSearch: true }];

beforeEach(() => {
  cap.keys = [];
  cap.go.mockClear();
});
afterEach(cleanup);

describe("the search key, once per press", () => {
  it("`/` and Mod+/ each go to Search once; a held key's repeat goes no more", () => {
    render(<MailKeys />);
    for (const chord of ["/", "mod+/"]) {
      cap.go.mockClear();
      press(chord, false);
      press(chord, true);
      expect(cap.go.mock.calls).toEqual([wanted]);
    }
  });

  it("a second fresh Mod+/ goes again, and the binding works inside an input", () => {
    render(<MailKeys />);
    press("mod+/", false);
    press("mod+/", false);
    expect(cap.go.mock.calls).toEqual([wanted, wanted]);
    expect(cap.keys.find((b) => b.chord === "mod+/")?.inInput).toBe(true);
  });
});
