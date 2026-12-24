import { ApiError, type Client } from "../api/client";
import { uploadOneShot } from "../api/routes";
import { loadTokens } from "../store/auth-store";
import type { SaveItem } from "../messages";
import { isAppStoreBuild } from "../config";
export type UploadResult = { kind: "done"; fileId: string } | { kind: "retry"; afterMs: number; message: string } | { kind: "failed"; message: string };
export const MAX_BACKOFF_MS = 300_000;
/** So often a save is sent again by itself when neither the network nor a busy server is to blame. */
const FEW_TRIES = 5;
export function backoffMs(attempts: number): number { return Math.min(2000 * 2 ** attempts, MAX_BACKOFF_MS); }
/** The server's "storage full" refusal names the plan that would fit and its price. */
const QUOTA_CODES = new Set(["quota_exceeded", "upload_quota_exceeded"]);
function codeOf(body: string): string | undefined {
  try { return (JSON.parse(body) as { code?: string }).code; } catch { return undefined; }
}
export const STORAGE_FULL_MESSAGE = "Your dosya storage is full. Delete files or empty the trash, then try again.";
function serverMessage(body: string, fallback: string, appStore: boolean): string {
  try {
    const j = JSON.parse(body) as { error?: string; code?: string; upgrade?: unknown };
    if (appStore && (QUOTA_CODES.has(j.code ?? "") || j.upgrade)) return STORAGE_FULL_MESSAGE;
    return j.error || fallback;
  } catch { return fallback; }
}
/** The server's word that a key was used up: for another file, or for one that has been deleted since. Waiting does not change it. */
function keyUsedUp(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 409) return false;
  try { return (JSON.parse(e.body) as { code?: string }).code === "idempotency_key_reused"; } catch { return false; }
}
export async function runUpload(item: SaveItem, deps: { client: Client; getBlob(id: string): Promise<Blob | null>; signal?: AbortSignal; appStore?: boolean }): Promise<UploadResult> {
  const blob = await deps.getBlob(item.id);
  if (!blob) return { kind: "failed", message: "Capture is gone" };
  const signIn = await loadTokens();
  try {
    const send = (idempotencyKey: string) => uploadOneShot(deps.client, { workspaceId: item.workspaceId, folderId: item.folderId, filename: item.filename, blob, sha256: item.sha256, idempotencyKey, signal: deps.signal });
    // Once, under a new key: the capture is still here, so it can still be saved.
    const r = await send(item.id).catch((e: unknown) => { if (keyUsedUp(e)) return send(crypto.randomUUID()); throw e; });
    return { kind: "done", fileId: r.fileId };
  } catch (e) {
    if (!(e instanceof ApiError)) return { kind: "retry", afterMs: backoffMs(item.attempts), message: "Waiting for network" };
    if (e.status === 429) return { kind: "retry", afterMs: (e.retryAfterS ?? 30) * 1000, message: "Rate limited" };
    // Two uploads in each other's way, and the next try settles it. Not so when the name belongs
    // to a file this person cannot see: that is a refusal, and it stays one.
    if (e.status === 409 && codeOf(e.body) !== "name_conflict" && !keyUsedUp(e)) return { kind: "retry", afterMs: (e.retryAfterS ?? 5) * 1000, message: "Finishing an earlier attempt" };
    if (e.status === 503 || e.status === 0) return { kind: "retry", afterMs: backoffMs(item.attempts), message: "Waiting for network" };
    // A server that stumbles is not a refusal. One that does so every time has to be told in the end.
    if (e.status >= 500 && item.attempts < FEW_TRIES) return { kind: "retry", afterMs: backoffMs(item.attempts), message: "Waiting for dosya" };
    if (e.status === 401) {
      // The same tokens as before: renewing them got no answer, and that ends no session. Newer ones
      // of the same person: another save renewed them while this one was on its way.
      const now = await loadTokens();
      const stands = !!signIn && (now?.refreshToken === signIn.refreshToken || (now?.user.id === signIn.user.id && item.attempts < FEW_TRIES));
      return stands ? { kind: "retry", afterMs: backoffMs(item.attempts), message: "Waiting for network" } : { kind: "failed", message: "Signed out" };
    }
    return { kind: "failed", message: serverMessage(e.body, `Upload refused (${e.status})`, deps.appStore ?? isAppStoreBuild()) };
  }
}
