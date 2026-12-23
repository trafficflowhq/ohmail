/**
 * A door's blanks, as the person typed them. The ceremony keeps them (a refusal never loses typed input); the page
 * draws them and hands each change back.
 */
export type Blanks<F extends string> = { readonly [K in F]: string };

/** The shortest password an account takes: the server refuses a shorter one, and the forms said so before the press. */
export const PASSWORD_MIN = 12;

export function passwordLength(value: string): number {
  return [...value].length;
}
