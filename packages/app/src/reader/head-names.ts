export { firstNames } from "@ohmail/app-logic/text/first-name";

/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string => {
  const name = p.name?.trim();
  return name && name !== p.address.trim() ? `${name} ${p.address}` : p.address;
};
