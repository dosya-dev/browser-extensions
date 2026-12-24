import { browser } from "wxt/browser";
import { LINK_UNCONFIRMED, type ShareLink } from "../api/routes";

/**
 * The links of the last ten minutes, by saved item and expiry.
 *
 * The popup closes with any click beside it and forgets what it did, so the next "Copy link"
 * would put a second live link beside the first. Whoever has a link can open the file: it stays
 * in session storage, never on disk, and goes when the sign-in ends.
 */
const PREFIX = "link:";
const KEPT_MS = 10 * 60_000;
/** Without `link`: a request went out, and its answer is on the way or was never seen. */
interface Kept { at: number; link?: ShareLink }

const running = new Map<string, Promise<string>>();
/** Goes up when a sign-in ends: what was asked for before is not kept after it. */
let signIn = 0;

export interface LinkRequest {
  now: number;
  /** The person was told that the last try may have made a link, and asks for another. */
  again?: boolean;
  make(): Promise<ShareLink>;
  isLive(link: ShareLink): Promise<boolean>;
}

/** The link that is there, the one that is just being made, or else a new one. */
export function linkFor(key: string, req: LinkRequest): Promise<string> {
  const current = running.get(key);
  if (current) return current;
  const mine = findOrMake(key, req).finally(() => { if (running.get(key) === mine) running.delete(key); });
  running.set(key, mine);
  return mine;
}

async function findOrMake(key: string, { now, again, make, isLive }: LinkRequest): Promise<string> {
  const mine = signIn;
  /** Not being able to remember a link must not cost the link. */
  const remember = async (kept: Kept | null) => {
    if (mine !== signIn) return;
    const area = browser.storage.session;
    await (kept ? area.set({ [PREFIX + key]: kept }) : area.remove(PREFIX + key)).catch(() => undefined);
  };
  const known = await recall(key, now);
  if (known?.link) {
    // A question nobody answers says nothing about the link, but the sign-in may end with it.
    const live = await isLive(known.link).catch(() => true);
    if (live && mine === signIn) return known.link.url;
  } else if (known && !again) {
    throw new Error(LINK_UNCONFIRMED);
  }
  await remember({ at: now });
  try {
    const link = await make();
    await remember({ at: now, link });
    return link.url;
  } catch (e) {
    if (!(e instanceof Error && e.message === LINK_UNCONFIRMED)) await remember(null);
    throw e;
  }
}

async function recall(key: string, now: number): Promise<Kept | undefined> {
  const kept = await everyLink();
  const old = Object.keys(kept).filter((k) => now - kept[k]!.at >= KEPT_MS);
  if (old.length) await browser.storage.session.remove(old);
  return old.includes(PREFIX + key) ? undefined : kept[PREFIX + key];
}

async function everyLink(): Promise<Record<string, Kept>> {
  const all = (await browser.storage.session.get(null)) as Record<string, Kept>;
  return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(PREFIX)));
}

export async function forgetLinks(): Promise<void> {
  signIn++;
  running.clear();
  const keys = Object.keys(await everyLink());
  if (keys.length) await browser.storage.session.remove(keys);
}
