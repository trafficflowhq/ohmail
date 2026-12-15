/** Load consented pictures through the session transport, keeping sender URLs out of network paths. */
import { imagePipeVia } from "@ohmail/app/host";
import { API_BASE, messageOf, pictureSession, privacy, requestPicture } from "../../api-client";
import { imageProxyUrl, type ImageDoor } from "../../shell/remote-images";

const pipe = imagePipeVia(requestPicture);
const pictures = new WeakMap<object, Map<string, string>>();

async function load(messageId: string, url: string): Promise<string | null> {
  const session = pictureSession();
  if (!session) return pipe.fetch(messageId, url);
  const key = JSON.stringify([messageId, url]);
  const cache = pictures.get(session) ?? new Map<string, string>();
  pictures.set(session, cache);
  const hit = cache.get(key);
  if (hit) return hit;
  const picture = await pipe.fetch(messageId, url);
  if (pictureSession() !== session) return null;
  if (picture && picture.length <= 512 * 1024) {
    if (cache.size >= 16) cache.delete(cache.keys().next().value!);
    cache.set(key, picture);
  }
  return picture;
}

export const WEB_IMAGES = {
  // Only a fragment in the parked markup. The server receives the values in a POST body.
  address: (messageId, url) => imageProxyUrl(API_BASE ?? "", window.location.origin, messageId, url).replace("?", "#"),
  load,
  record: async (messageId) => {
    try {
      await privacy.loadRemote(messageId);
    } catch (err) {
      throw new Error(messageOf(err));
    }
  },
} satisfies ImageDoor;
