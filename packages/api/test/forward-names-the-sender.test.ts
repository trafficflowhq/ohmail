import { afterEach, describe, expect, it, vi } from "vitest";
import { messages } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { forwardWorld } from "./_forward-world.js";

/** The head over a forwarded letter names its sender as a mail program does: `From: Name <address>`. */

afterEach(() => { vi.restoreAllMocks(); });

async function headFor(fromName: string | null): Promise<string> {
  const w = await forwardWorld({ admission: "device" });
  await w.db.update(messages).set({ fromName }).where(eq(messages.subject, "Q3 plan"));
  const res = await w.press("forward-head");
  expect(res.status, "the forward sends").toBe(200);
  const text = w.smtp.delivered[0]?.text ?? "";
  expect(text, "the letter itself is quoted").toContain("Here is the plan.");
  return text.split("\n").find((line) => line.startsWith("From:")) ?? "";
}

describe("the sender in the head of a forwarded letter", () => {
  it("carries the name and the address", async () => {
    expect(await headFor("Lena\n Berg")).toBe("From: Lena Berg <lena@atelier.example>");
  });

  it("is the address alone without a name, or with the address as the name", async () => {
    expect(await headFor(null)).toBe("From: lena@atelier.example");
    vi.restoreAllMocks();
    expect(await headFor("Lena@Atelier.example")).toBe("From: lena@atelier.example");
  });

  it.each(["Desk <desk@other.example>", "Desk \u202eelpmaxe", "desk@other.example"])(
    "is the address alone where the name could pass for another sender: %j",
    async (name) => {
      expect(await headFor(name)).toBe("From: lena@atelier.example");
    },
  );
});
