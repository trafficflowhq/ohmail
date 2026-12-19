import { lazyView } from "../frame/lazy-view.js";

export const ReplySheet = lazyView(() => import("./Reply.js").then((m) => ({ default: m.ReplySheet })));
export const ReplySent = lazyView(() => import("./Reply.js").then((m) => ({ default: m.ReplySent })));
