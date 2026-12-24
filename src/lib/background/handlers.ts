import type { Message, PopupState, Destination, SaveItem } from "../messages";
import type { Client } from "../api/client";
import { createShareLink, isShareLinkLive, listWorkspaces } from "../api/routes";
import { isOwner, loadTokens } from "../store/auth-store";
import { getDestination, setDestination, rememberFolder, getPendingPkce, SIGN_IN_PENDING_MS, getAnimations, setAnimations } from "../store/prefs";
import { listItems, putItem, getItem, deleteItem, deleteBlob, updateItem, changeItem, EXPIRED } from "../store/items";
import { linkFor } from "../store/links";
import { captureImage, captureScreenshot, captureSelection } from "../capture/capture";
import { imageFilename } from "../capture/filename";
import { completeSignIn, signOut as doSignOut } from "../auth/sign-in";
import { badgeText } from "../queue/runner";
import { rememberBlocked } from "../permissions";
import { StorageError } from "../store/db";
export interface BackgroundContext {
  client: Client; refresher: { refresh(): Promise<string | null> };
  runner: { tick(): Promise<void>; recoverOnStartup(): Promise<number>; running: Set<string> };
  now(): number;
  captureTab(): Promise<string>; activeTab(): Promise<{ id: number; title: string; url: string }>;
  askPage(tabId: number): Promise<{ text: string; title: string; url: string }>;
  /**
   * Gets a tab ready to draw the save flight, and remembers it for this item.
   *
   * Called at CAPTURE time on purpose. Reaching into a page needs permission
   * for it, and by default all the extension holds is `activeTab`, which the
   * click or the shortcut grants. Chrome keeps that grant until the tab
   * navigates, so injecting later worked there; Safari lets it lapse almost
   * at once, so the injection at upload-completion time threw and the flight
   * was silently never drawn.
   */
  primeAnimation?(tabId: number, itemId: string): void;
  fetchImage(url: string): Promise<Response>;
  fetchViaPage(tabId: number, url: string): Promise<{ bytes: Uint8Array; sha256: string; contentType: string }>;
  /** Whether the person has allowed the extension to read images from this site. */
  isAllowed?(url: string): Promise<boolean>;
  notify(title: string, message: string): Promise<void>; setBadge(text: string): Promise<void>;
  startSignIn(): Promise<{ ok: boolean; error?: string }>;
}
/** What the popup lists: the ten newest saves and every older one that is not saved, because
 *  nothing else still shows that one. The popup asks every two seconds, so a long list goes
 *  without most of its previews. */
function recentSaves(items: SaveItem[]): SaveItem[] {
  return items.filter((i, n) => n < 10 || i.state !== "done").map((i, n) => (n < 50 ? i : { ...i, thumb: undefined }));
}
/** Not a blocked image, which was never fetched, nor one whose content was deleted. */
const isUnsent = (i: SaveItem) => i.state !== "done" && !(i.state === "failed" && (i.imageUrl || i.message === EXPIRED));
const isSameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const signedOut = { ok: false, error: "signed-out" } as const;
const whatFailed = (e: unknown) => ({ ok: false, error: e instanceof StorageError ? "not-stored" : "no-page" });
export function createHandlers(ctx: BackgroundContext) {
  /** The number on the icon. Where it cannot be drawn, what was just stored or cleared still counts. */
  async function refreshBadge() { await listItems().then((items) => ctx.setBadge(badgeText(items))).catch(() => undefined); }
  /** Where a save goes, or the code for why there is no such place. */
  async function destinationOrDefault(userId: string): Promise<Destination | "signed-out" | "no-answer" | "no-workspace"> {
    const d = await getDestination(); if (d) return d;
    const ws = await listWorkspaces(ctx.client).catch(() => null);
    if ((await loadTokens())?.user.id !== userId) return "signed-out"; // while the list was on its way
    if (!ws) return "no-answer";
    if (!ws.length) return "no-workspace";
    const def = { workspaceId: ws[0].id, workspaceName: ws[0].name, folderId: null, folderName: ws[0].name };
    await setDestination(def); return def;
  }
  /** Hands a finished capture to the queue. One that was still being made when its person signed
   *  out is dropped: it must neither stay on this computer nor go out under another name. */
  async function afterCapture(item: SaveItem, userId: string) {
    if (!(await isOwner(userId))) { await deleteItem(item.id); await deleteBlob(item.id); return signedOut; }
    await refreshBadge(); void ctx.runner.tick(); return { ok: true };
  }
  /** The number on the icon is this person's now, and what waited for the sign-in goes out. */
  async function afterSignIn<T extends { ok: boolean }>(r: T): Promise<T> {
    if (r.ok) { await refreshBadge(); void ctx.runner.tick(); }
    return r;
  }
  let signingIn = false;
  async function signInPending(): Promise<boolean> {
    const pending = await getPendingPkce();
    return !!pending && Date.now() - pending.startedAt < SIGN_IN_PENDING_MS;
  }
  /** The person a save is made for. Without one the sign-in starts, and there is no save. */
  async function requireSignedIn(): Promise<string | null> {
    const t = await loadTokens(); if (t) return t.user.id;
    if (!(await signInPending())) void ctx.startSignIn().then(afterSignIn);
    return null;
  }
  async function saveScreenshot(tab?: { id: number; title: string; url: string }) {
    const userId = await requireSignedIn(); if (userId === null) return signedOut;
    const destination = await destinationOrDefault(userId); if (typeof destination === "string") return { ok: false, error: destination };
    try {
      const activeTab = tab ?? (await ctx.activeTab());
      const item = await captureScreenshot({ captureTab: ctx.captureTab, activeTab: async () => ({ title: activeTab.title, url: activeTab.url }), destination, now: ctx.now() });
      ctx.primeAnimation?.(activeTab.id, item.id);
      return afterCapture(item, userId);
    } catch (e) { return whatFailed(e); }
  }
  async function saveSelection(tab?: { id: number; title: string; url: string }, preloaded?: { text: string; title: string; url: string }) {
    const userId = await requireSignedIn(); if (userId === null) return signedOut;
    const destination = await destinationOrDefault(userId); if (typeof destination === "string") return { ok: false, error: destination };
    try {
      const activeTab = tab ?? (await ctx.activeTab());
      const r = await captureSelection({ askPage: () => (preloaded ? Promise.resolve(preloaded) : ctx.askPage(activeTab.id)), destination, now: ctx.now() });
      if ("empty" in r) return { ok: false, error: "no-selection" };
      ctx.primeAnimation?.(activeTab.id, r.id);
      return afterCapture(r, userId);
    } catch (e) { return whatFailed(e); }
  }
  async function storeBlockedImage(imageUrl: string, tab: { title: string; url: string }, destination: Destination) {
    const now = ctx.now();
    const item: SaveItem = {
      id: crypto.randomUUID(), filename: imageFilename(imageUrl, null, tab.title), state: "failed", kind: "image",
      sourceUrl: tab.url, sourceTitle: tab.title, workspaceId: destination.workspaceId, folderId: destination.folderId,
      folderName: destination.folderName, sha256: "", bytes: 0, createdAt: now, updatedAt: now, fileId: null,
      message: "blocked", attempts: 0, nextAttemptAt: now, imageUrl,
    };
    await putItem(item);
    await rememberBlocked(imageUrl);
    await refreshBadge();
  }
  async function saveImage(imageUrl: string, tab: { id: number; title: string; url: string }) {
    const userId = await requireSignedIn(); if (userId === null) return signedOut;
    const destination = await destinationOrDefault(userId); if (typeof destination === "string") return { ok: false, error: destination };
    const r = await captureImage({ imageUrl, pageTitle: tab.title, pageUrl: tab.url, destination, now: ctx.now(),
      fetchBackground: (u) => ctx.fetchImage(u), fetchViaPage: (u) => ctx.fetchViaPage(tab.id, u) });
    if ("error" in r) {
      if (!(await isOwner(userId))) return signedOut;
      if (r.error === "blocked") await storeBlockedImage(imageUrl, tab, destination);
      return { ok: false, error: r.error };
    }
    ctx.primeAnimation?.(tab.id, r.id);
    return afterCapture(r, userId);
  }
  /** Images that are being fetched again. A second click meanwhile must not make a second file of one. */
  const fetching = new Set<string>();
  async function retryBlockedImage(item: SaveItem) {
    const userId = await requireSignedIn(); if (userId === null) return signedOut;
    const destination: Destination = { workspaceId: item.workspaceId, workspaceName: "", folderId: item.folderId, folderName: item.folderName ?? "" };
    const r = await captureImage({ imageUrl: item.imageUrl!, pageTitle: item.sourceTitle, pageUrl: item.sourceUrl, destination, now: ctx.now(),
      fetchBackground: (u) => ctx.fetchImage(u), fetchViaPage: () => Promise.reject(new Error("no-page")) });
    if ("error" in r) {
      const row = await updateItem(item.id, { message: r.error });
      // So that the popup offers to allow the site again, also after "Not now". One that is
      // allowed already refuses for a reason of its own, and there is nothing left to offer.
      if (row && r.error === "blocked" && !(await ctx.isAllowed?.(item.imageUrl!))) await rememberBlocked(item.imageUrl!);
      return { ok: false, error: r.error };
    }
    await deleteItem(item.id);
    return afterCapture(r, userId);
  }
  async function handle(msg: Message): Promise<unknown> {
    switch (msg.type) {
      case "get-state": {
        const t = await loadTokens(); const items = await listItems();
        const destination = t ? await destinationOrDefault(t.user.id) : null;
        const state: PopupState = { signedIn: !!t, user: t?.user ?? null, destination: typeof destination === "string" ? null : destination, animations: await getAnimations(), recent: recentSaves(items),
          savedToday: items.filter((i) => i.state === "done" && isSameDay(i.updatedAt, ctx.now())).length,
          queued: items.filter((i) => i.state === "queued" && i.nextAttemptAt <= ctx.now()).length + items.filter((i) => i.state === "uploading").length,
          waiting: items.filter((i) => i.state === "queued" && i.nextAttemptAt > ctx.now()).length,
          unsent: items.filter(isUnsent).length };
        return state;
      }
      case "sign-in": {
        // Not signInPending: where the sign-in is a tab, nobody hears that it was closed, and the
        // button would do nothing for minutes.
        if (signingIn) return { ok: true };
        signingIn = true;
        try { return await afterSignIn(await ctx.startSignIn()); } finally { signingIn = false; }
      }
      case "sign-out": await doSignOut(ctx.client); await refreshBadge(); return { ok: true };
      case "save-screenshot": return saveScreenshot();
      case "save-selection": return saveSelection();
      case "set-destination": {
        if (!(await loadTokens())) return signedOut; // a second window can show the popup for two more seconds
        await setDestination(msg.destination); await rememberFolder(msg.destination); return { ok: true };
      }
      case "set-animations": await setAnimations(msg.on); return { ok: true };
      case "retry": {
        const item = await getItem(msg.itemId);
        // An image the site refused has no bytes here, so it is fetched again whatever the last answer was.
        if (item?.state === "failed" && item.imageUrl) {
          if (fetching.has(item.id)) return { ok: true };
          fetching.add(item.id);
          return retryBlockedImage(item).finally(() => fetching.delete(item.id));
        }
        // The popup's list can be two seconds old. What has been saved since has no bytes any
        // more, and sending it again would turn it into a refused save.
        await changeItem(msg.itemId, (cur) => (cur.state === "failed" || cur.state === "queued" ? { state: "queued", nextAttemptAt: ctx.now(), message: null } : null));
        await refreshBadge(); void ctx.runner.tick(); return { ok: true };
      }
      case "copy-link": {
        const fileId = (await listItems()).find((i) => i.id === msg.itemId)?.fileId;
        if (!fileId) return { ok: false };
        const now = ctx.now();
        const expiresAt = msg.expiresDays ? Math.floor(now / 1000) + msg.expiresDays * 86400 : null;
        return { url: await linkFor(`${msg.itemId}:${msg.expiresDays}`, {
          now, again: msg.again,
          make: () => createShareLink(ctx.client, fileId, expiresAt),
          isLive: (link) => isShareLinkLive(ctx.client, fileId, link),
        }) };
      }
      case "get-token": return { accessToken: (await loadTokens())?.accessToken ?? null };
      case "token-expired": return { accessToken: await ctx.refresher.refresh() };
      case "extension-callback": return afterSignIn(await completeSignIn({ code: msg.code, state: msg.state }));
      default: return { ok: false };
    }
  }
  return { handle, saveImage, saveScreenshot, saveSelection, refreshBadge,
    async onCommand(name: string) {
      if (name !== "save-default") return;
      const tab = await ctx.activeTab();
      const sel = await ctx.askPage(tab.id).catch(() => ({ text: "", title: tab.title, url: tab.url }));
      return sel.text.trim() ? saveSelection(tab, sel) : saveScreenshot(tab);
    },
  };
}
