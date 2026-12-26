/**
 * Find the meeting link after an incomplete video entry.
 *
 * With a video entry missing uri before a working video, convertEvent returned item.event.url null.
 * The working entry alone returned its URL. Now we walk all video entries until we find a valid
 * link, while keeping the hangoutLink preference and array order.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";

describe("conference next video: finding the link after an incomplete entry", () => {
  it("skips missing uri and empty uri to find the third entry", () => {
    const raw = {
      id: "event-one",
      iCalUID: "event-one",
      status: "confirmed",
      start: { date: "2026-11-17" },
      end: { date: "2026-11-18" },
      conferenceData: {
        entryPoints: [
          { entryPointType: "video", meetingCode: "abc-123" },
          { entryPointType: "video", uri: "" },
          { entryPointType: "video", uri: "https://meet.example/one" },
        ],
      },
    };
    const zones = intlZones();
    const now = Date.UTC(2026, 10, 16);
    const result = convertEvent(raw, zones, now);

    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      expect(result.item.event.url).toBe("https://meet.example/one");
    }
  });

  it("phone entry before two valid videos cannot win", () => {
    const raw = {
      id: "event-two",
      iCalUID: "event-two",
      status: "confirmed",
      start: { date: "2026-11-17" },
      end: { date: "2026-11-18" },
      conferenceData: {
        entryPoints: [
          { entryPointType: "phone", uri: "tel:+1234567890" },
          { entryPointType: "video", uri: "https://meet.example/first" },
          { entryPointType: "video", uri: "https://meet.example/second" },
        ],
      },
    };
    const zones = intlZones();
    const now = Date.UTC(2026, 10, 16);
    const result = convertEvent(raw, zones, now);

    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      expect(result.item.event.url).toBe("https://meet.example/first");
    }
  });

  it("valid hangoutLink overrides both video entries", () => {
    const raw = {
      id: "event-three",
      iCalUID: "event-three",
      hangoutLink: "https://meet.example/hangout",
      status: "confirmed",
      start: { date: "2026-11-17" },
      end: { date: "2026-11-18" },
      conferenceData: {
        entryPoints: [
          { entryPointType: "video", uri: "https://meet.example/video-one" },
          { entryPointType: "video", uri: "https://meet.example/video-two" },
        ],
      },
    };
    const zones = intlZones();
    const now = Date.UTC(2026, 10, 16);
    const result = convertEvent(raw, zones, now);

    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      expect(result.item.event.url).toBe("https://meet.example/hangout");
    }
  });

  it("with no usable link still requires an upsert and no URL", () => {
    const raw = {
      id: "event-four",
      iCalUID: "event-four",
      status: "confirmed",
      start: { date: "2026-11-17" },
      end: { date: "2026-11-18" },
      conferenceData: {
        entryPoints: [
          { entryPointType: "video", meetingCode: "abc" },
          { entryPointType: "video", uri: "" },
        ],
      },
    };
    const zones = intlZones();
    const now = Date.UTC(2026, 10, 16);
    const result = convertEvent(raw, zones, now);

    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      expect(result.item.event.url).toBeNull();
    }
  });
});
