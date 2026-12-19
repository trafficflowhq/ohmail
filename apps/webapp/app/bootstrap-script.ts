import { cookieFromJar } from "@ohmail/app-logic/storage/cookie-jar";
import { ownerBeforePaint, secureCookieContext } from "@ohmail/app-logic/storage/owner-cookie";
import { ERASED_DECLARATION } from "@ohmail/app-logic/session/account-erased";
import { NAMED_FEED_KINDS, clientHeaders, mirrorDbName } from "@ohmail/client-engine";

export interface EarlyPage {
  owner: string;
  family: string;
  controller: AbortController;
  promise: Promise<{ response: Response; since?: string; received: number } | null>;
}

declare global {
  interface Window { ohmailEarlyPage?: EarlyPage; ohmailPageEnabled?: boolean }
}

export const hintKey = "ohmail.bootstrap.api";
export const pagePath = "/bootstrap?v=1&part=page&limit=40&types=" + NAMED_FEED_KINDS.join(",");
// Each tab can outlive a rolling deployment. Unversioned builds use the requested kind list.
export const unsupportedKey = "ohmail.bootstrap.unsupported." + encodeURIComponent(process.env.NEXT_PUBLIC_BUILD || pagePath);

/** Also runs in the document before hydration. Never erase a different account's hint. */
export function refusedHint(status: number, expected: string, key: string, unsupported: string): void {
  if (status !== 400 && status !== 404) return;
  try {
    if (localStorage.getItem(key) === expected) localStorage.removeItem(key);
    if (status === 400) sessionStorage.setItem(unsupported, "1");
  } catch { /* storage unavailable */ }
}

/** Read only the two metadata entries. The engine checks the actual cursor again at use. */
export function mirrorCursor(owner: string, name: string): Promise<string | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let cold = false;
    open.onupgradeneeded = event => {
      cold = event.oldVersion === 0;
      open.transaction?.abort();
    };
    open.onerror = () => cold ? resolve(undefined) : reject();
    open.onblocked = () => reject();
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("meta", "readonly");
        const meta = tx.objectStore("meta");
        const stamp = meta.get("__owner");
        const cursor = meta.get("cursor");
        tx.onabort = () => reject();
        tx.oncomplete = () => {
          if (stamp.result !== owner) return reject();
          const value = cursor.result;
          resolve(typeof value === "string" && value !== "0" ? value : undefined);
        };
      } catch {
        reject();
      } finally { db.close(); }
    };
  });
}

/**
 * Static program only. Neither the identity nor the answer is rendered into the document.
 * Eleven minutes is the earliest renewal (four fifths of fifteen minutes less jitter).
 * Unknown age, a changed jar, or a missing family leaves the request to session transport.
 */
export function bootstrapScript(): string {
  const base = process.env.NEXT_PUBLIC_API_BASE;
  if (base !== "/api") return "";
  const headers = { ...clientHeaders("web", process.env.NEXT_PUBLIC_APP_VERSION), ...ERASED_DECLARATION };
  return `(function(){try{
    if(window.ohmailEarlyPage || location.pathname!=="/" || new URLSearchParams(location.search).has("demo"))return;
    if(sessionStorage.getItem("${unsupportedKey}"))return;
    window.ohmailPageEnabled=true;
    var owner=${ownerBeforePaint(null)}, base=${JSON.stringify(base)};
    if(!owner || localStorage.getItem("${hintKey}")!==JSON.stringify([owner,location.origin+base]))return;
    var prefix=(${secureCookieContext.toString()})()?"__Host-":"";
    var family=(${cookieFromJar.toString()})(document.cookie,"tf_family",prefix);
    var age=Date.now()-Number(localStorage.getItem("ohmail.session.mintedAt"));
    if(!family || !(age>=0 && age<660000))return;
    var controller=new AbortController(), jar=document.cookie;
    var early=window.ohmailEarlyPage={owner,family,controller};
    var expire=setTimeout(function(){
      if(window.ohmailEarlyPage===early){controller.abort();delete window.ohmailEarlyPage}
    },6000);
    early.promise=(${mirrorCursor.toString()})(owner,"${mirrorDbName("")}"+owner).then(function(since){
      if(jar!==document.cookie || controller.signal.aborted)return null;
      var headers=${JSON.stringify(headers)};
      headers["X-Ohmail-Expected-Account"]=owner;
      headers["X-Ohmail-Expected-Family"]=family;
      headers["x-ohmail-reader-zone"]=Intl.DateTimeFormat().resolvedOptions().timeZone;
      return fetch(base+"${pagePath}"+(since?"&since="+encodeURIComponent(since):""),{
        headers,cache:"no-store",signal:controller.signal
      }).then(function(response){
        (${refusedHint.toString()})(response.status,JSON.stringify([owner,location.origin+base]),"${hintKey}","${unsupportedKey}");
        return {response,since,received:Date.now()};
      });
    }).catch(function(){return null});
  }catch(e){}})();`;
}
