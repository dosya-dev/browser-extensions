import { browser } from "wxt/browser";
import { currentClient } from "../lib/config";
import { createClient } from "../lib/api/client";
import { createRefresher } from "../lib/auth/refresh";
import { loadTokens } from "../lib/store/auth-store";
import { changeItem, deleteBlob, getBlob, getItem, listItems, sweepItems } from "../lib/store/items";
import { createRunner, badgeText } from "../lib/queue/runner";
import { applyOffscreenMessage, type OffscreenMessage } from "../lib/queue/offscreen-results";
import { createTeller } from "../lib/queue/tell";
import { paced } from "../lib/queue/paced";
import { getAnimations } from "../lib/store/prefs";
import { runUpload, type UploadResult } from "../lib/upload/one-shot";
import { clientForItem } from "../lib/upload/own-client";
import { uploadViaOffscreen } from "../lib/offscreen/manager";
import { createHandlers } from "../lib/background/handlers";
import { installMenus, MENU } from "../lib/background/menus";
import { errorCode, reason } from "../lib/background/reasons";
import { clearLeftovers, startSignIn } from "../lib/auth/sign-in";
import { originPattern } from "../lib/permissions";
import { ChunkAssembler } from "../lib/capture/chunks";
import { TooLargeError } from "../lib/capture/stream-cap";
import type { Message, SaveItem } from "../lib/messages";

export default defineBackground(() => {
  /** For work nobody waits for. What fails here is tried again at the next alarm. */
  const inBackground = (work: Promise<unknown>) => { work.catch(() => undefined); };
  // A session that cannot be renewed is over; saying so beats silence.
  const refresher = createRefresher(undefined, { onEnded: () => inBackground(notify("Signed out of dosya", "Sign in again from the popup", "signed-out")) });
  const isFirefox = import.meta.env.BROWSER === "firefox";
  // Safari ships the Chromium build but has neither offscreen documents nor notifications:
  // uploads then run on the background itself (the Firefox path) and results show in the popup.
  const hasOffscreen = typeof (browser as { offscreen?: unknown }).offscreen !== "undefined";
  const uploadDirectly = isFirefox || !hasOffscreen;
  /** A notice with an id takes the place of an earlier one with the same id; without one it is always new. */
  const showNotice = async (title: string, message: string, id = "") => {
    const n = (browser as { notifications?: { create(id: string, o: { type: "basic"; iconUrl: string; title: string; message: string }): Promise<string> } }).notifications;
    if (!n) return;
    await n.create(id, { type: "basic", iconUrl: browser.runtime.getURL("/icon/128.png"), title, message });
  };
  const notify = isFirefox ? paced(showNotice, 1000) : showNotice;
  const tellRefused = createTeller({ notify });
  const auth = {
    get: async () => (await loadTokens())?.accessToken ?? null,
    refresh: () => refresher.refresh(),
  };
  const client = createClient(auth);
  async function report(p: Promise<{ ok: boolean; error?: string }>) {
    try {
      const r = await p;
      if (!r.ok && r.error && r.error !== "signed-out") await notify("Could not save", r.error === "blocked" ? `${reason(r.error)}; allow it in the popup` : reason(r.error));
    } catch (e) { await notify("Could not save", reason(errorCode(e))); }
  }
  /** A save is reported once, whichever of the two offscreen result paths arrives first. */
  const notified = new Set<string>();
  function notifySaved(itemId: string, filename: string) {
    if (notified.has(itemId)) return;
    notified.add(itemId);
    void notify("Saved to dosya", filename);
    void flyOnPage(itemId);
  }
  /** The tab each capture came from, noted while its permission grant was live. */
  const captureTabs = new Map<string, number>();
  /**
   * Draws the flight in the tab the capture came from.
   *
   * Messaging a content script that is ALREADY running needs no permission, so
   * this tries that first: the script was injected at capture time, back when
   * the click's `activeTab` grant was live. Injecting here is only a fallback
   * for a tab that lost its script, and it is the step Safari refuses once the
   * grant has lapsed. Best effort throughout: a tab that cannot take the script
   * (a store page, a PDF) simply shows nothing.
   */
  async function flyOnPage(itemId: string) {
    const noted = captureTabs.get(itemId);
    captureTabs.delete(itemId);
    try {
      if (!(await getAnimations())) return;
      let tabId = noted;
      if (typeof tabId !== "number") {
        const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = tab?.id;
      }
      if (typeof tabId !== "number") return;
      // No preview in the message: the content script draws into the host
      // page, and nothing derived from the capture belongs there.
      const play = () => browser.tabs.sendMessage(tabId as number, { type: "play-save" });
      try {
        await play();
      } catch {
        await ensurePageScript(tabId);
        await play();
      }
    } catch { /* no page to draw on */ }
  }
  /** Not when its row is gone: that person has signed out, and what they saved is nobody else's business. */
  const sayWhenDone = async (item: SaveItem, r: UploadResult) => { if (r.kind === "done" && (await getItem(item.id))) notifySaved(item.id, item.filename); };
  async function executor(item: SaveItem) {
    if (!uploadDirectly) {
      const r = await uploadViaOffscreen(item, (await loadTokens())?.accessToken ?? null);
      await sayWhenDone(item, r);
      return r;
    }
    const keepalive = setInterval(() => { void browser.runtime.getPlatformInfo(); }, 20_000);
    try {
      const r = await runUpload(item, { client: clientForItem(item.id, auth), getBlob });
      await sayWhenDone(item, r);
      return r;
    } finally { clearInterval(keepalive); }
  }
  const setBadge = async (text: string) => { await browser.action.setBadgeText({ text }); await browser.action.setBadgeBackgroundColor({ color: "#16a34a" }); };
  /** After every change to the queue: the number on the icon, and a word about what was refused. */
  const queueChanged = () => { inBackground(listItems().then((items) => setBadge(badgeText(items)))); inBackground(tellRefused()); };
  // While nobody is signed in the queue stands still. Sending would get every save that waits
  // refused, one after the other, and the person who signs in again would have to retry them all.
  const runner = createRunner({ executor, ready: async () => !!(await loadTokens()), onChange: queueChanged });
  async function ensurePageScript(tabId: number) { await browser.scripting.executeScript({ target: { tabId }, files: ["/content-scripts/page.js"] }).catch(() => undefined); }
  const handlers = createHandlers({
    client, refresher, runner, now: () => Date.now(),
    captureTab: () => browser.tabs.captureVisibleTab({ format: "png" }),
    primeAnimation: (tabId, itemId) => {
      captureTabs.set(itemId, tabId);
      void ensurePageScript(tabId);
    },
    activeTab: async () => { const [t] = await browser.tabs.query({ active: true, lastFocusedWindow: true }); return { id: t?.id ?? -1, title: t?.title ?? "", url: t?.url ?? "" }; },
    askPage: async (tabId) => { await ensurePageScript(tabId); return (await browser.tabs.sendMessage(tabId, { type: "page-selection" })) as { text: string; title: string; url: string }; },
    fetchImage: (u) => fetch(u, { credentials: "omit" }),
    isAllowed: async (u) => { try { return await browser.permissions.contains({ origins: [originPattern(u)] }); } catch { return false; } },
    fetchViaPage: async (tabId, url) => {
      await ensurePageScript(tabId);
      const port = browser.tabs.connect(tabId, { name: "page-image" });
      return new Promise((resolve, reject) => {
        let settled = false;
        const settle = (fn: () => void) => { if (settled) return; settled = true; fn(); };
        const a = new ChunkAssembler();
        port.onDisconnect.addListener(() => settle(() => reject(new Error("no-page"))));
        port.onMessage.addListener(async (m: { index?: number; b64?: string; done?: boolean; sha256?: string; contentType?: string; error?: string }) => {
          if (m.error) { settle(() => reject(m.error === "too-large" ? new TooLargeError(0) : new Error(m.error))); port.disconnect(); return; }
          if (m.b64 !== undefined && m.index !== undefined) { a.push(m.index, m.b64); return; }
          if (m.done) {
            try { const bytes = await a.finish(m.sha256!); settle(() => resolve({ bytes, sha256: m.sha256!, contentType: m.contentType ?? "" })); }
            catch (e) { settle(() => reject(e)); }
            finally { port.disconnect(); }
          }
        });
        port.postMessage({ url });
      });
    },
    notify,
    setBadge,
    startSignIn: () => startSignIn({ client: currentClient() }),
  });
  /** Menus and alarms do not survive every restart, and onInstalled fires only once, so both
   *  are re-armed at every background start. installMenus removes before it creates, and an
   *  alarm is left alone when it already exists so its schedule is not reset on every wake. */
  async function ensureAlarm(name: string, periodInMinutes: number) {
    if (await browser.alarms.get(name)) return;
    await browser.alarms.create(name, { periodInMinutes });
  }
  async function rearm() {
    await installMenus();
    await ensureAlarm("queue-tick", 1);
    await ensureAlarm("sweep", 60);
  }
  browser.runtime.onStartup.addListener(() => { inBackground(runner.recoverOnStartup().then(() => runner.tick())); });
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === "queue-tick") { inBackground(runner.tick()); inBackground(tellRefused()); }
    if (a.name === "sweep") inBackground(sweepItems(Date.now()).then(tellRefused));
  });
  browser.commands.onCommand.addListener((name) => { void report(handlers.onCommand(name).then((r) => r ?? { ok: true })); });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    const t = { id: tab?.id ?? -1, title: tab?.title ?? "", url: tab?.url ?? "" };
    if (info.menuItemId === MENU.image && info.srcUrl) void report(handlers.saveImage(info.srcUrl, t));
    if (info.menuItemId === MENU.selection) void report(handlers.saveSelection(t));
    if (info.menuItemId === MENU.screenshot) void report(handlers.saveScreenshot(t));
  });
  /** The offscreen document reports its outcome as a message as well as through its reply,
   *  so an upload that outlived the worker still lands. Applying it twice is a no-op. */
  async function applyOffscreen(msg: OffscreenMessage): Promise<void> {
    if (msg.type === "upload-progress") return; // the message itself kept the worker awake
    const settled = await changeItem(msg.itemId, (cur) => applyOffscreenMessage(cur, msg, Date.now()));
    if (!settled) return;
    if (settled.state === "done") {
      await deleteBlob(msg.itemId).catch(() => undefined); // the hourly sweep tries again
      notifySaved(msg.itemId, settled.filename);
    }
    queueChanged();
  }
  browser.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object" || !("type" in msg)) return;
    if (msg.type === "upload-progress" || msg.type === "upload-done" || msg.type === "upload-failed") {
      inBackground(applyOffscreen(msg));
      return;
    }
    handlers.handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: errorCode(e) }));
    return true;
  });
  void rearm();
  inBackground(clearLeftovers());
  inBackground(runner.recoverOnStartup().then(() => runner.tick()));
});
