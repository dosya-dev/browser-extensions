import { shareEndpoint, buildShareLinkBody } from "@dosya-dev/shared/share/payload";
import { ApiError, type Client } from "./client";
import type { AuthUser } from "../messages";
export interface Workspace { id: string; name: string }
export interface Folder { id: string; name: string; parentId: string | null }
export async function listWorkspaces(c: Client): Promise<Workspace[]> {
  const r = await c.json<{ workspaces: Array<{ id: string; name: string; e2ee_mode: number }> }>("/api/workspaces");
  return r.workspaces.filter((w) => w.e2ee_mode === 0).map(({ id, name }) => ({ id, name }));
}
export async function listFolders(c: Client, workspaceId: string): Promise<Folder[]> {
  const r = await c.json<{ folders: Array<{ id: string; name: string; parent_id: string | null }> }>(`/api/folders/tree?workspace_id=${encodeURIComponent(workspaceId)}`);
  return r.folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parent_id }));
}
export async function createFolder(c: Client, workspaceId: string, parentId: string | null, name: string): Promise<Folder> {
  // Safe to send twice: a folder of that name that is already there is the one that comes back.
  const r = await c.json<{ folder: { id: string; name: string; parent_id: string | null } }>("/api/folders", { method: "POST", replay: true, body: JSON.stringify({ workspace_id: workspaceId, parent_id: parentId, name }) });
  return { id: r.folder.id, name: r.folder.name, parentId: r.folder.parent_id };
}
export interface UploadArgs { workspaceId: string; folderId: string | null; filename: string; blob: Blob; sha256: string; idempotencyKey: string; signal?: AbortSignal }
export async function uploadOneShot(c: Client, a: UploadArgs): Promise<{ fileId: string; replayed: boolean }> {
  const q = new URLSearchParams({ workspace_id: a.workspaceId });
  if (a.folderId) q.set("folder_id", a.folderId);
  q.set("file_name", a.filename);
  const res = await c.fetch(`/api/upload/file?${q.toString()}`, { method: "PUT", body: a.blob, signal: a.signal, headers: { "X-Dosya-Sha256": a.sha256, "X-Dosya-Idempotency-Key": a.idempotencyKey } });
  const body = (await res.json()) as { file: { id: string } };
  return { fileId: body.file.id, replayed: res.headers.get("X-Dosya-Idempotent-Replay") === "true" };
}
/** What createShareLink throws when the link may exist although no usable answer came back.
 *  The popup reads it from the background's reply, which carries String(error). */
export const LINK_UNCONFIRMED = "link-unconfirmed";
/** `expiresAt` is what the server made of the one we asked for: a workspace may allow less. */
export interface ShareLink { id: string; url: string; expiresAt: number | null }
interface LinkRow { id: string; url: string; expires_at?: number | null; is_password_protected?: number | boolean }
/** Every request makes a link of its own, so this one is never sent again. It has a limit
 *  because the next click on "Copy link" waits for it instead of starting another. */
export async function createShareLink(c: Client, fileId: string, expiresAt: number | null): Promise<ShareLink> {
  const target = { kind: "file" as const, fileIds: [fileId] as const };
  const r = await c.json<{ link?: LinkRow } | null>(shareEndpoint(target, "link"), { method: "POST", signal: AbortSignal.timeout(30_000), body: JSON.stringify(buildShareLinkBody({ target, expiresAt })) })
    .catch((e: unknown) => { throw e instanceof ApiError && e.outcomeUnknown ? new Error(LINK_UNCONFIRMED) : e; });
  if (!r?.link?.url) throw new Error(LINK_UNCONFIRMED);
  return { id: r.link.id, url: r.link.url, expiresAt: r.link.expires_at ?? null };
}
/** Whether a link still is what it was when we made it: not revoked, its file not gone, and
 *  neither its expiry changed nor a password set since. Somebody waits for a link we have, so
 *  without an answer in a few seconds this fails. */
export async function isShareLinkLive(c: Client, fileId: string, link: ShareLink): Promise<boolean> {
  const listed = await c.json<{ links: LinkRow[] }>(shareEndpoint({ kind: "file", fileIds: [fileId] }, "link"), { signal: AbortSignal.timeout(5_000) })
    .catch((e: unknown) => { if (e instanceof ApiError && e.status === 404) return { links: [] }; throw e; });
  return listed.links.some((l) => l.id === link.id && (l.expires_at ?? null) === link.expiresAt && !l.is_password_protected);
}
export async function exchangeCode(base: string, a: { code: string; verifier: string; client: string }): Promise<{ accessToken: string; refreshToken: string; user: AuthUser }> {
  const res = await fetch(`${base}/api/auth/extension/exchange`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: a.code, code_verifier: a.verifier, client: a.client }) });
  if (!res.ok) throw new Error(`exchange failed (${res.status})`);
  const b = (await res.json()) as { access_token: string; refresh_token: string; user: { id: string; email: string; name: string } };
  return { accessToken: b.access_token, refreshToken: b.refresh_token, user: { id: b.user.id, email: b.user.email, name: b.user.name } };
}
export async function logout(c: Client, refreshToken: string): Promise<void> {
  await c.fetch("/api/auth/mobile/logout", { method: "POST", replay: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: refreshToken }) }).catch(() => undefined);
}
