/** @vitest-environment jsdom */
// A fresh `w` writes the layout preference once; a held key's repeats write no more; the palette's offer still runs.
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailKeys } from "../../src/mail/ground/MailKeys.js";

type Binding = {
  chord: string;
  disabled?: boolean;
  when?: (event: KeyboardEvent) => boolean;
  run: (event: KeyboardEvent) => void;
};
type Offer = { id: string; run: () => void };

const cap = vi.hoisted(() => ({
  keys: [] as Binding[],
  offers: [] as Offer[],
  change: vi.fn(),
  setLayout: vi.fn(),
}));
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
      route: { place: "ohbox", stage: null, open: null },
      plan: {},
      host: {
        device: { window: {} },
        features: { reader: NONE, places: { write: NONE, search: NONE, ohbox: NONE } },
      },
      commands: { write: vi.fn(), go: vi.fn() },
    }),
    usePaletteOffers: (_source: string, offers: readonly Offer[]) => void (cap.offers = [...offers]),
    useSignal: () => ({ width: 800, posture: "flat" }),
  });
});
vi.mock("../../src/text/index.js", (load) => keep(load, { useText: () => (word: string) => word }));
vi.mock("../../src/mail-state/account-display.js", (load) =>
  keep(load, { useAccountDisplay: () => ({ change: cap.change }) }),
);
vi.mock("@ohmail/ui/theme", (load) =>
  keep(load, {
    useOptionalTheme: () => ({ layoutEnabled: true, layout: "classic", setLayout: cap.setLayout }),
  }),
);
vi.mock("../../src/write/index.js", (load) => keep(load, { useWriting: () => ({ replyTo: null }) }));
// Dispatch as the registry does: a binding runs only when not disabled and its `when` allows the press.
function pressW(repeat: boolean) {
  const binding = cap.keys.find((b) => b.chord === "w");
  expect(binding, "the layout key is bound").toBeTruthy();
  if (!binding || binding.disabled) return;
  const event = { key: "w", repeat } as unknown as KeyboardEvent;
  if (binding.when && !binding.when(event)) return;
  binding.run(event);
}

beforeEach(() => {
  cap.keys = [];
  cap.offers = [];
  cap.change.mockClear();
  cap.setLayout.mockClear();
});
afterEach(cleanup);

describe("the layout key, once per press", () => {
  it("writes the display preference once, and the repeats of a held key write no more", () => {
    render(<MailKeys />);
    for (const repeat of [false, true, true, true]) pressW(repeat);
    expect(cap.change.mock.calls).toEqual([
      [{ member: "layout", value: "zero", action: "set", mode: "edit" }],
    ]);
    expect(cap.setLayout).toHaveBeenCalledTimes(1);
    expect(cap.setLayout).toHaveBeenCalledWith("zero");
  });

  it("the palette's offer switches the layout, and a second call switches it again", () => {
    render(<MailKeys />);
    const offer = cap.offers.find((o) => o.id === "mail.layout");
    expect(offer, "the palette offers the layout switch").toBeTruthy();
    offer?.run();
    expect(cap.change).toHaveBeenCalledTimes(1);
    offer?.run();
    expect(cap.change).toHaveBeenCalledTimes(2);
  });
});
