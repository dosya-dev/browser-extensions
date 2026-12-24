import { browser } from "wxt/browser";

export function originPattern(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host}/*`;
}

/** Only an http(s) image can be re-fetched under a granted origin, so a data:, blob: or
 *  extension: image is never offered as something the user could allow. */
export function isRequestableOrigin(url: string): boolean {
  try { const p = new URL(url).protocol; return p === "https:" || p === "http:"; } catch { return false; }
}

/** One change of the list at a time. The popup and the background both read it and write it
 *  back whole, and the lock, unlike a queue in here, holds between the two. */
let last: Promise<unknown> = Promise.resolve();
function changeBlocked<T>(change: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request("blocked-origins", change) as Promise<T>;
  const mine = last.then(change, change);
  last = mine.catch(() => undefined);
  return mine;
}

export async function rememberBlocked(url: string): Promise<void> {
  if (isRequestableOrigin(url)) await changeBlocked(() => addBlocked(url));
}
async function addBlocked(url: string): Promise<void> {
  const cur = ((await browser.storage.local.get("blockedOrigins")).blockedOrigins as string[] | undefined) ?? [];
  const p = originPattern(url);
  if (!cur.includes(p)) await browser.storage.local.set({ blockedOrigins: [...cur, p] });
}

export async function peekBlocked(): Promise<string[]> {
  return ((await browser.storage.local.get("blockedOrigins")).blockedOrigins as string[] | undefined) ?? [];
}

export const takeBlocked = (seen: string[]): Promise<string[]> => changeBlocked(() => removeBlocked(seen));
async function removeBlocked(seen: string[]): Promise<string[]> {
  const cur = ((await browser.storage.local.get("blockedOrigins")).blockedOrigins as string[] | undefined) ?? [];
  const taken = cur.filter((p) => seen.includes(p));
  const remaining = cur.filter((p) => !seen.includes(p));
  if (remaining.length) await browser.storage.local.set({ blockedOrigins: remaining });
  else await browser.storage.local.remove("blockedOrigins");
  return taken;
}

export async function requestOrigins(patterns: string[]): Promise<boolean> {
  if (!patterns.length) return true;
  return browser.permissions.request({ origins: patterns });
}
