/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeTopOverlay, openLayers } from "@ohmail/ui/base";
import { NONE } from "../../src/host/index.js";
import { CalendarPanels } from "../../src/calendar/CalendarPanels.js";

// The empty invitations panel on a phone stands over the week: Back must close it before the host leaves.
const ground = vi.hoisted(() => ({
  back: { subscribe: () => () => undefined } as { subscribe: () => () => void } | string,
}));

vi.mock("../../src/frame/commands.js", () => {
  const Invitations = () => <div role="dialog" data-empty-panel="" />;
  return {
    useFrame: () => ({
      host: {
        features: { calendar: { panels: { invitations: Invitations } } },
        signals: { back: ground.back },
      },
    }),
  };
});
vi.mock("../../src/agenda/index.js", () => ({ AgendaView: () => null }));

const viewProps = (onClose: () => void, open: string | null) =>
  ({
    where: { place: "week", agenda: { first: "", days: [], more: () => undefined } },
    route: { open, words: { panel: "invitations" } },
    plan: { device: "phone" },
    keysHere: false,
    input: {},
    acts: {},
    edge: {},
    onClose,
    onAgendaRow: () => undefined,
    agendaPanel: { visible: true, compact: false, toggle: () => undefined },
  }) as unknown as ComponentProps<typeof CalendarPanels>;

afterEach(cleanup);

describe("the empty phone invitations panel and the system's back", () => {
  it("counts as one layer, and Back closes the panel", () => {
    const onClose = vi.fn();
    ground.back = { subscribe: () => () => undefined };
    const view = render(<CalendarPanels {...viewProps(onClose, null)} />);
    expect(openLayers(), "the standing panel counts one layer").toBe(1);
    let took = false;
    act(() => {
      took = closeTopOverlay();
    });
    expect(took, "Back is spent on the panel").toBe(true);
    expect(onClose, "closing the panel asks the shell once").toHaveBeenCalledTimes(1);
    view.unmount();
    expect(openLayers(), "the layer goes with the panel").toBe(0);
  });

  it("owes no layer with an open event or without a back", () => {
    const onClose = vi.fn();
    ground.back = { subscribe: () => () => undefined };
    const event = render(<CalendarPanels {...viewProps(onClose, "meeting-1")} />);
    expect(openLayers(), "an open event takes Back first").toBe(0);
    event.unmount();
    ground.back = NONE;
    const bare = render(<CalendarPanels {...viewProps(onClose, null)} />);
    expect(openLayers(), "a host without a back owes no layer").toBe(0);
    bare.unmount();
  });
});
