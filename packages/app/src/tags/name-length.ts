/** The service's ceiling on a tag name: over it the write is refused (40 after collapsing spaces). */
export const tagNameTooLong = (name: string) => name.length > 40;
