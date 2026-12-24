import { withStore, withStores, request } from "./db";
import { forgetLinks } from "./links";
import type { AuthUser } from "../messages";
export interface StoredTokens { accessToken: string; refreshToken: string; user: AuthUser }
type TokenRow = StoredTokens & { key: "tokens" };
/** Whose captures and settings are on this computer while nobody is signed in: the person whose
 *  session ended by itself, or null after a sign-out, which leaves nothing of anybody. Without
 *  a record nobody knows, as after an older version. */
interface OwnerRow { key: "owner"; userId: string | null }
const tokensIn = async (auth: IDBObjectStore) => (await request(auth.get("tokens"))) as TokenRow | undefined;
async function ownerIn(auth: IDBObjectStore): Promise<string | null | undefined> {
  const tokens = await tokensIn(auth);
  return tokens ? tokens.user.id : ((await request(auth.get("owner"))) as OwnerRow | undefined)?.userId;
}
const isAnother = (owner: string | null | undefined, user: AuthUser) => owner !== undefined && !!user.id && owner !== user.id;

/** Only the tokens, which the tests need. A person signs in with signInAs. */
export const saveTokens = (t: StoredTokens) => withStore("auth", "readwrite", (s) => { s.put({ key: "tokens", ...t }); });
export async function loadTokens(): Promise<StoredTokens | null> {
  const row = await withStore("auth", "readonly", tokensIn);
  if (!row) return null;
  const { key: _k, ...t } = row; return t;
}
/** Puts a renewed pair in the place of the one that was sent for it, or ends that sign-in, and
 *  with it the links that were made under it, when the server refused it. False when it is no longer the present sign-in: the person has signed
 *  out or in again meanwhile, and an answer that comes this late must not touch anything. */
export async function replaceTokens(sent: StoredTokens, next: { accessToken: string; refreshToken: string } | null): Promise<boolean> {
  const replaced = await withStore("auth", "readwrite", async (s) => {
    const cur = await tokensIn(s);
    if (cur?.refreshToken !== sent.refreshToken) return false;
    if (next) s.put({ ...cur, ...next });
    else { s.delete("tokens"); s.put({ key: "owner", userId: cur.user.id } satisfies OwnerRow); }
    return true;
  });
  if (replaced && !next) await forgetLinks().catch(() => undefined);
  return replaced;
}
/** Whether what is on this computer belongs to this person. Not while somebody else is signed
 *  in, and not after a sign-out. */
export const isOwner = (userId: string) => withStore("auth", "readonly", async (s) => (await ownerIn(s)) === userId);
export const isSomeoneElse = (user: AuthUser) => withStore("auth", "readonly", async (s) => isAnother(await ownerIn(s), user));
const empty = (s: Record<"items" | "blobs" | "prefs", IDBObjectStore>) => { s.items.clear(); s.blobs.clear(); s.prefs.clear(); };
/** Signs this person in. The same person as before finds everything in its place, captures that
 *  still wait included. For anybody else it is cleared in the same step. */
export const signInAs = (t: StoredTokens) => withStores(["auth", "items", "blobs", "prefs"], "readwrite", async (s) => {
  if (isAnother(await ownerIn(s.auth), t.user)) empty(s);
  s.auth.delete("owner");
  s.auth.put({ key: "tokens", ...t });
});
/** Takes the account off this computer, all of it in one step, and returns the refresh token it
 *  had, because the server still has to be told. */
export const forgetAccount = () => withStores(["auth", "items", "blobs", "prefs"], "readwrite", async (s) => {
  const refreshToken = (await tokensIn(s.auth))?.refreshToken ?? null;
  s.auth.clear(); empty(s);
  s.auth.put({ key: "owner", userId: null } satisfies OwnerRow);
  return refreshToken;
});
/** Whether the last thing that happened here was a sign-out. Then nothing may be left, and what
 *  was still being written at that moment is cleared. */
export const clearAfterSignOut = () => withStores(["auth", "items", "blobs", "prefs"], "readwrite", async (s) => {
  if ((await ownerIn(s.auth)) !== null) return false;
  empty(s); return true;
});
