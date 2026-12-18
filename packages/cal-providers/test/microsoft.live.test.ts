import { twin } from "./support/night.ts";
import { microsoft } from "./microsoft.live.ts";
twin(microsoft, "microsoft", [
  "delegated calendar rights",
  "recurring invitation",
  "delayed delivery",
  "series reply",
  "occurrence reply",
  "cancelled day",
  "moved exception outside window",
  "rotated provider id",
]);
