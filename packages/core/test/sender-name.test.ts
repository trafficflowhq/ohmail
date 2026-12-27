import { expect, it } from "vitest";
import { SHARED_PROVIDER_DOMAINS } from "../src/rule-order.js";
import { ownNameSuits } from "../src/sender-name.js";

/** An address at a provider private people use; the domain comes from the product's own list. */
const atPrivateProvider = (local: string) => `${local}@${[...SHARED_PROVIDER_DOMAINS][0]!}`;

it("a person's own name stands in the connect form only where the address speaks for that person", () => {
  const suits = (address: string) => ownNameSuits(address, "Anna Lea Berger");
  for (const address of ["anna@home.example", "berger.a@work.example", "aberger7@work.example"]) expect(suits(address), address).toBe("always");
  expect(suits(atPrivateProvider("nightowl")), "one person's, so long as it is the only mailbox").toBe("first");
  for (const address of [
    "hello@studio.example", "praxis@home.example", "no-reply@home.example", "releases@home.example", "ab@home.example",
    atPrivateProvider("info"), "anna", "@home.example", "",
  ]) expect(suits(address), address).toBe("never");
});
