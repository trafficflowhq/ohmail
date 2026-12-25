import { ServiceError } from "@trafficflow/services/mail";
import { serviceContext } from "../context.js";
import type { ApiDeps, DraftFilesPort } from "../deps.js";
import { answer } from "../responses.js";
import type { Route } from "../router.js";
import { readBody } from "./shared.js";
import type { RequestOf } from "@ohmail/wire";

const filesOf = (deps: ApiDeps): DraftFilesPort => {
  const files = deps.services?.draftFiles;
  if (!files) throw new ServiceError("draft_files_off", 404, "this server keeps no files of drafts");
  return files;
};

/**
 * THE FILES OF A DRAFT ON A SERVER (mail 0257): announced, then handed over piece by piece as JSON under the ordinary body
 * ceiling, so every client and relay that carries a draft carries them. Server compositions only, and only with a file
 * store; elsewhere, and for an account the switch does not name, the answer is one 404 and the device keeps its own copy.
 * Nothing here hands out an address of the store, and a file's bytes never travel under the type it was stored with.
 */
export const draftFilesRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/drafts/:id/files",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps, params) => {
      const files = filesOf(deps);
      const body = await readBody<RequestOf<"POST /drafts/:id/files">>(req);
      const { answer: told, seq } = await files.announce(serviceContext(deps, req), params.id!, body);
      return answer<"POST /drafts/:id/files">()(told, seq === null ? {} : { status: 201, seq });
    },
  },
  {
    method: "POST",
    pattern: "/drafts/:id/files/:fileId/pieces",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps, params) => {
      const files = filesOf(deps);
      const body = await readBody<RequestOf<"POST /drafts/:id/files/:fileId/pieces">>(req);
      const { file, seq } = await files.putPiece(serviceContext(deps, req), params.id!, params.fileId!, body);
      return answer<"POST /drafts/:id/files/:fileId/pieces">()(file, seq === null ? {} : { seq });
    },
  },
  {
    method: "GET",
    pattern: "/drafts/:id/files/:fileId",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps, params) => {
      const asked = new URL(req.url).searchParams.get("piece") ?? "0";
      const piece = /^\d{1,6}$/.test(asked) ? Number(asked) : -1;
      const part = await filesOf(deps).readPiece(serviceContext(deps, req), params.id!, params.fileId!, piece);
      return answer<"GET /drafts/:id/files/:fileId">()(part, { headers: { "Cache-Control": "no-store" } });
    },
  },
  {
    method: "DELETE",
    pattern: "/drafts/:id/files/:fileId",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps, params) => {
      const { seq } = await filesOf(deps).remove(serviceContext(deps, req), params.id!, params.fileId!);
      return answer<"DELETE /drafts/:id/files/:fileId">()(null, { status: 204, ...(seq === null ? {} : { seq }) });
    },
  },
];
