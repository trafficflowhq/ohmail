import { isNull, ne, or } from "drizzle-orm";
import { folderState } from "@trafficflow/db";

// A forwarded delete records its origin without a delete stamp. A live copy found in Trash has neither.
export function hasTrashOrigin(trash: string | null, row: { desired: string | null; trashedFrom: string | null }) {
  return trash !== null && row.desired === trash && row.trashedFrom !== null;
}

// No row to lock on first filing. A concurrent Delete can insert one before the upsert lands.
export function canFileOnConflict(trash: string | null) {
  return trash === null ? undefined : or(ne(folderState.desiredFolder, trash), isNull(folderState.trashedFrom));
}
