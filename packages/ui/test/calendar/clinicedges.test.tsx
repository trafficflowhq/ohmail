/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../../src/calendar/Grids/EventChip.js";

afterEach(cleanup);

const place = { top: 0, height: 60 };
const timeEdges = { start: "Start", end: "End" };

describe("a block's resize edges speak their room", () => {
  it("gives both edges of each block the chip's description", () => {
    render(
      <>
        <EventChip
          size="block"
          tone={null}
          title="Clinic"
          label="Clinic 12–13"
          second="East"
          place={place}
          timeEdges={timeEdges}
          onResizeKey={() => undefined}
        />
        <EventChip
          size="block"
          tone={null}
          title="Clinic"
          label="Clinic 12–13"
          second="West"
          place={place}
          timeEdges={timeEdges}
          onResizeKey={() => undefined}
        />
      </>,
    );
    for (const [room, start, end] of [
      ["East", "Start Clinic 12–13", "End Clinic 12–13"],
      ["West", "Start Clinic 12–13", "End Clinic 12–13"],
    ] as const) {
      const chip = screen.getByRole("button", { name: "Clinic 12–13", description: room });
      const startEdge = screen.getByRole("button", { name: start, description: room });
      const endEdge = screen.getByRole("button", { name: end, description: room });
      expect(startEdge.getAttribute("aria-describedby")).toBe(chip.getAttribute("aria-describedby"));
      expect(endEdge.getAttribute("aria-describedby")).toBe(chip.getAttribute("aria-describedby"));
    }
  });

  it("stays quiet on the edges when the name already says the detail", () => {
    render(
      <EventChip
        size="block"
        tone={null}
        title="Clinic"
        label="Clinic, East"
        second="East"
        place={place}
        timeEdges={timeEdges}
        onResizeKey={() => undefined}
      />,
    );
    for (const name of ["Start Clinic, East", "End Clinic, East"]) {
      const edge = screen.getByRole("button", { name });
      expect(edge.hasAttribute("aria-describedby")).toBe(false);
    }
  });
});
