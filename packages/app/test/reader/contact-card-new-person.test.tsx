/**
 * WHAT THE TEST ASKS: the reader puts its own address first when mailbox data arrives, so another person can stand at
 * the same place in the head. A card opened there must start anew: a choice made for one address never holds for the next.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

function Choice() {
  const [domain, setDomain] = useState(false);
  return <button onClick={() => setDomain(true)}>{domain ? "whole domain" : "this sender"}</button>;
}
const host = { features: { reader: { Screening: Choice } } };
vi.mock("../../src/frame/index.js", async (load) => ({
  ...(await load<typeof import("../../src/frame/index.js")>()),
  useFrame: () => ({ host }),
}));

import { Contact } from "../../src/reader/contact/Screening.js";
import type { ContactOf } from "../../src/reader/contact/Contact.js";

afterEach(cleanup);

const anchor = document.createElement("button");
const at = (address: string): ContactOf => ({ name: null, address, slot: "m to 0", anchor }) as ContactOf;

it("a choice for one person does not stay for the next at the same place", () => {
  const { rerender } = render(<Contact person={at("ada@one.example")} onClose={() => undefined} />);
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button").textContent).toBe("whole domain");
  rerender(<Contact person={{ ...at("ada@one.example") }} onClose={() => undefined} />);
  expect(screen.getByRole("button").textContent, "the same person keeps the choice").toBe("whole domain");
  rerender(<Contact person={at("bo@two.example")} onClose={() => undefined} />);
  expect(screen.getByRole("button").textContent).toBe("this sender");
});
