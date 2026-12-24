import { browser } from "wxt/browser";
export interface SaveItem {
  id: string; filename: string; state: "captured" | "queued" | "uploading" | "done" | "failed";
  kind: "image" | "selection" | "screenshot"; sourceUrl: string; sourceTitle: string;
  workspaceId: string; folderId: string | null; folderName?: string; sha256: string; bytes: number;
  createdAt: number; updatedAt: number; fileId: string | null; message: string | null; attempts: number; nextAttemptAt: number;
  imageUrl?: string;
  /** Small JPEG preview as a data URL; absent for text and for images the platform could not decode. */
  thumb?: string;
  /** On a refused save: when the person was told, and 0 as long as that is still to be done.
   *  Rows without it have nothing to tell, and rows of older versions never carry it. */
  toldAt?: number;
}
export interface AuthUser { id: string; email: string; name: string }
export interface Destination { workspaceId: string; workspaceName: string; folderId: string | null; folderName: string }
export interface PopupState {
  signedIn: boolean; user: AuthUser | null; destination: Destination | null;
  recent: SaveItem[];
  /** Saves that went out today. More than `recent` lists. */
  savedToday: number;
  queued: number; waiting: number;
  /** Saves whose content is only on this computer, whether they wait or were refused. */
  unsent: number;
  /** Whether the save flight is drawn on the page. */
  animations: boolean;
}
export type Message =
  | { type: "get-state" }
  | { type: "sign-in" }
  | { type: "sign-out" }
  | { type: "save-screenshot" }
  | { type: "save-selection" }
  | { type: "set-destination"; destination: Destination }
  | { type: "set-animations"; on: boolean }
  | { type: "retry"; itemId: string }
  /** `again`: the person was told that the last try may have made a link, and asks for another. */
  | { type: "copy-link"; itemId: string; expiresDays: 7 | 30 | null; again?: boolean }
  | { type: "get-token" }
  | { type: "token-expired" }
  | { type: "upload-progress"; itemId: string; bytes: number }
  | { type: "upload-done"; itemId: string; fileId: string }
  | { type: "upload-failed"; itemId: string; status: number; message: string; retryAfterS: number | null }
  | { type: "extension-callback"; code: string; state: string };
export type ReplyFor<T extends Message> =
  T extends { type: "get-state" } ? PopupState :
  T extends { type: "get-token" } ? { accessToken: string | null } :
  T extends { type: "token-expired" } ? { accessToken: string | null } :
  T extends { type: "copy-link" } ? { url: string } | { ok: false } :
  { ok: boolean; error?: string };
export function send<T extends Message>(m: T): Promise<ReplyFor<T>> {
  return browser.runtime.sendMessage(m) as Promise<ReplyFor<T>>;
}
