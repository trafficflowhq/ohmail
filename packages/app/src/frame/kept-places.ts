import { createContext } from "react";

/** The places the person keeps in the sidebar that otherwise stand there only while they are open, by id. */
export const KeptPlaces = createContext<ReadonlySet<string>>(new Set());
