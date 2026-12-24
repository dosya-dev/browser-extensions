import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { PopupState } from "../../lib/messages";
import { rememberFolder } from "../../lib/store/prefs";
const sendMock = vi.fn();
vi.mock("../../lib/messages", async (orig) => ({ ...(await orig<typeof import("../../lib/messages")>()), send: (m: unknown) => sendMock(m) }));
import App from "./App";

const done: PopupState["recent"][number] = { id: "1", filename: "golden-hour-field.jpg", state: "done", kind: "image", sourceUrl: "https://u", sourceTitle: "U", workspaceId: "ws", folderId: "fo", folderName: "Autumn shoot", sha256: "", bytes: 10, createdAt: Date.now() - 1000, updatedAt: Date.now(), fileId: "file_1", message: null, attempts: 0, nextAttemptAt: 0 };
const signedIn: PopupState = { signedIn: true, user: { id: "u", email: "firat@dosya.dev", name: "Firat Kaya" }, destination: { workspaceId: "ws", workspaceName: "Personal", folderId: "fo", folderName: "Autumn shoot" }, recent: [done, { ...done, id: "2", filename: "moodboard.webp", state: "queued", nextAttemptAt: Date.now() + 60000, message: "Waiting for network" }], queued: 0, waiting: 1, unsent: 1, savedToday: 12, animations: true };

let root: Root; let el: HTMLDivElement;
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; sendMock.mockReset(); el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el); });
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
const mount = async () => { await act(async () => { root.render(<App />); }); await flush(); };
const click = async (label: string) => { const b = [...el.querySelectorAll("button")].find((x) => x.textContent?.includes(label) || x.getAttribute("aria-label") === label); expect(b, label).toBeTruthy(); await act(async () => { b!.click(); }); };

describe("popup, layout A", () => {
  it("signed out: the button asks for the dosya origins, then sends sign-in", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, signedIn: false, user: null } : { ok: true }));
    fakeBrowser.permissions.request = vi.fn(async () => true);
    await mount();
    expect(el.textContent).toContain("Sign in with dosya");
    await click("Sign in with dosya");
    await flush();
    expect(fakeBrowser.permissions.request).toHaveBeenCalledWith({ origins: ["https://api.dosya.dev/*", "https://app.dosya.dev/*"] });
    expect(sendMock).toHaveBeenCalledWith({ type: "sign-in" });
    const permissionCall = (fakeBrowser.permissions.request as unknown as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder[0];
    const signInCall = sendMock.mock.invocationCallOrder[sendMock.mock.calls.findIndex((c) => (c[0] as { type: string }).type === "sign-in")];
    expect(permissionCall).toBeLessThan(signInCall);
  });
  it("signed out: says how many saves another account would delete", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, signedIn: false, user: null, unsent: 3 } : { ok: true }));
    await mount();
    expect(el.textContent).toContain("3 saves on this computer were not sent yet. Sign in with the account that made them. Another account deletes them.");
  });
  it("signed out: one save, and none", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, signedIn: false, user: null, unsent: 1 } : { ok: true }));
    await mount();
    expect(el.textContent).toContain("1 save on this computer was not sent yet. Sign in with the account that made it. Another account deletes it.");
  });
  it("signed out: nothing is said when nothing waits", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, signedIn: false, user: null, unsent: 0 } : { ok: true }));
    await mount();
    expect(el.textContent).not.toContain("not sent yet");
  });
  it("signed out: a refused permission shows why and does not sign in", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, signedIn: false, user: null } : { ok: true }));
    fakeBrowser.permissions.request = vi.fn(async () => false);
    await mount();
    await click("Sign in with dosya");
    await flush();
    expect(el.textContent).toContain("dosya needs permission to reach api.dosya.dev to save files");
    expect(sendMock).not.toHaveBeenCalledWith({ type: "sign-in" });
  });
  it("signed in: header, destination, both actions, recent rows with states, footer counts", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    expect(el.textContent).toContain("firat@dosya.dev"); expect(el.textContent).toContain("FK");
    expect(el.textContent).toContain("Autumn shoot");
    expect(el.textContent).toContain("Save visible screenshot"); expect(el.textContent).toContain("Save selection");
    expect(el.textContent).toContain("golden-hour-field.jpg"); expect(el.textContent).toContain("Waiting for network");
    expect(el.textContent).toContain("12 saved today"); expect(el.textContent).toContain("1 waiting");
    await click("Save visible screenshot");
    expect(sendMock).toHaveBeenCalledWith({ type: "save-screenshot" });
  });
  it("a saved row links to the file in dosya and shows its thumbnail; a waiting row does neither", async () => {
    const withThumb = { ...signedIn, recent: [{ ...done, thumb: "data:image/jpeg;base64,AQID" }, signedIn.recent[1]!] };
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? withThumb : { ok: true }));
    await mount();
    const links = [...el.querySelectorAll("a[title='Open in dosya']")] as HTMLAnchorElement[];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://app.dosya.dev/files?view=file_1"]);
    expect(links[0]!.target).toBe("_blank");
    expect(links[0]!.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AQID");
  });
  it("the account button shows who is signed in and starts account deletion", async () => {
    // Apple requires deletion to be reachable from inside the app. It finishes
    // on dosya, because it needs a password and a confirmation, so what this
    // pins is that the route STARTS here and lands on the deletion page itself
    // rather than somewhere the person has to go looking.
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    await click("Account");
    const panel = el.querySelector("[role=dialog][aria-label=Account]");
    expect(panel, "account panel").toBeTruthy();
    expect(panel!.textContent).toContain("Firat Kaya");
    expect(panel!.textContent).toContain("firat@dosya.dev");
    const remove = Array.from(panel!.querySelectorAll("a")).find((a) => a.textContent?.includes("Delete account"));
    expect(remove?.getAttribute("href")).toBe("https://app.dosya.dev/profile/delete");
    expect(remove?.target).toBe("_blank");
  });

  it("settings offers Help and About alongside Sign out", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    await click("Settings");
    const menu = el.querySelector("[role=menu]");
    expect(menu, "settings menu").toBeTruthy();
    const links = Object.fromEntries(
      Array.from(menu!.querySelectorAll("a")).map((a) => [a.textContent?.trim(), a.getAttribute("href")]),
    );
    expect(links).toEqual({ Help: "https://dosya.dev/help/", About: "https://dosya.dev/about/" });
    expect(menu!.textContent).toContain("Sign out");
  });

  it("the Safari build, sold through the App Store, links nowhere that sells a plan", async () => {
    // Apple takes it as a free companion app (3.1.3(f)) only if nothing in it
    // leads to buying. The web app has Billing and the marketing site Pricing,
    // so a saved row is plain, Open dosya and About are gone, and Help is the
    // extension's own help article. Rejected under 3.1.1 on 2026-10-27.
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
    );
    try {
      sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
      await mount();
      expect(el.querySelectorAll("a[title='Open in dosya']")).toHaveLength(0);
      expect(el.textContent).toContain("golden-hour-field.jpg");
      expect(el.textContent).not.toContain("Open dosya");
      await click("Settings");
      const menu = el.querySelector("[role=menu]");
      const links = Object.fromEntries(
        Array.from(menu!.querySelectorAll("a")).map((a) => [a.textContent?.trim(), a.getAttribute("href")]),
      );
      expect(links).toEqual({ Help: "https://help.dosya.dev/extension/save-from-browser" });
    } finally {
      ua.mockRestore();
    }
  });

  it("settings carries an Animations switch that writes the preference", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    await click("Settings");
    const toggle = el.querySelector("[role=menuitemcheckbox]") as HTMLButtonElement | null;
    expect(toggle, "animations switch").toBeTruthy();
    expect(toggle!.textContent).toContain("Animations");
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    await act(async () => { toggle!.click(); });
    expect(sendMock).toHaveBeenCalledWith({ type: "set-animations", on: false });
  });

  it("shows the Animations switch off once the preference is off", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, animations: false } : { ok: true }));
    await mount();
    await click("Settings");
    expect(el.querySelector("[role=menuitemcheckbox]")!.getAttribute("aria-checked")).toBe("false");
  });

  it("copy link opens the dialog with 7 days preselected and copies the url", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : m.type === "copy-link" ? { url: "https://dosya.dev/s/abc" } : { ok: true }));
    await mount();
    await click("Copy link");
    expect(el.textContent).toContain("Anyone with the link can view");
    expect([...el.querySelectorAll("button[aria-pressed='true']")].map((b) => b.textContent)).toEqual(["7 days"]);
    await click("Copy link");
    expect(sendMock).toHaveBeenCalledWith({ type: "copy-link", itemId: "1", expiresDays: 7 });
    expect(writeText).toHaveBeenCalledWith("https://dosya.dev/s/abc");
    expect(el.textContent).toContain("Copied");
  });
  it("a waiting row's retry button sends retry", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    await click("Retry now");
    expect(sendMock).toHaveBeenCalledWith({ type: "retry", itemId: "2" });
  });
  describe("a button that comes to nothing says why", () => {
    const alertText = () => el.querySelector("[role=alert]")?.textContent ?? "";
    const winter = { workspaceId: "ws", workspaceName: "Personal", folderId: "w", folderName: "Winter shoot" };
    const setRecent = () => rememberFolder(winter);
    /** The popup with this answer to everything but the state. */
    const answering = async (reply: () => Promise<unknown>) => {
      sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : reply()));
      await mount();
      expect(alertText()).toBe("");
    };
    it("nothing is selected on the page", async () => {
      await answering(async () => ({ ok: false, error: "no-selection" }));
      await click("Save selection"); await flush();
      expect(alertText()).toBe("Select some text first");
    });
    it("the page cannot be captured", async () => {
      await answering(async () => ({ ok: false, error: "no-page" }));
      await click("Save visible screenshot"); await flush();
      expect(alertText()).toBe("This page cannot be captured");
    });
    it("the capture cannot be stored", async () => {
      await answering(async () => ({ ok: false, error: "not-stored" }));
      await click("Save visible screenshot"); await flush();
      expect(alertText()).toBe("The capture could not be stored on this computer; check its free space");
    });
    it("dosya cannot be reached before the first folder is known", async () => {
      await answering(async () => ({ ok: false, error: "no-answer" }));
      await click("Save visible screenshot"); await flush();
      expect(alertText()).toBe("Could not reach dosya; check your connection and try again");
    });
    it("an image is still blocked after another try", async () => {
      await answering(async () => ({ ok: false, error: "blocked" }));
      await click("Retry now"); await flush();
      expect(alertText()).toBe("This site blocks saving");
    });
    it("an error of the program is never shown as it is", async () => {
      await answering(async () => ({ ok: false, error: "TypeError: x is undefined" }));
      await click("Save visible screenshot"); await flush();
      expect(alertText()).toBe("Could not save, try again");
    });
    it("no answer comes back because the background was stopped", async () => {
      await answering(async () => { throw new Error("The message port closed before a response was received."); });
      await click("Save selection"); await flush();
      expect(alertText()).toBe("Could not save, try again");
    });
    it("the notice goes with the next try, and a save that works shows up at once", async () => {
      const replies = [{ ok: false, error: "no-selection" }, { ok: true }];
      await answering(async () => replies.shift());
      await click("Save selection"); await flush();
      expect(alertText()).toBe("Select some text first");
      const asked = sendMock.mock.calls.filter((c) => (c[0] as { type: string }).type === "get-state").length;
      await click("Save selection"); await flush();
      expect(alertText()).toBe("");
      expect(sendMock.mock.calls.filter((c) => (c[0] as { type: string }).type === "get-state").length).toBeGreaterThan(asked);
    });
    it("the sign-in is over: the sign-in page says it, so there is no notice", async () => {
      let over = false; let arrive!: (s: unknown) => void;
      sendMock.mockImplementation(async (m: { type: string }) => {
        if (m.type === "get-state") return over ? new Promise((r) => { arrive = r; }) : signedIn;
        over = true; return { ok: false, error: "signed-out" };
      });
      await mount();
      await click("Save visible screenshot"); await flush();
      expect(alertText(), "nor while that page is still on its way").toBe("");
      await act(async () => { arrive({ ...signedIn, signedIn: false, user: null }); });
      expect(el.textContent).toContain("Sign in with dosya");
      expect(alertText()).toBe("");
    });
    it("the folder could not be changed", async () => {
      await setRecent();
      sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : m.type === "set-destination" ? { ok: false, error: "not-stored" } : { accessToken: null }));
      vi.stubGlobal("fetch", vi.fn(async () => new Response('{"workspaces":[],"folders":[]}', { status: 200 })));
      try {
        await mount();
        await click("Personal / Autumn shoot"); await flush();
        await vi.waitFor(() => expect(el.textContent).toContain("Personal / Winter shoot"));
        await click("Personal / Winter shoot"); await flush();
      } finally { vi.unstubAllGlobals(); }
      expect(sendMock).toHaveBeenCalledWith({ type: "set-destination", destination: winter });
      expect(alertText()).toBe("Could not change the folder, try again");
      expect(el.querySelector("[role=dialog]")).toBeNull();
    });
    it("the picker closes also when the background does not answer a second time", async () => {
      await setRecent(); let gone = false;
      sendMock.mockImplementation(async (m: { type: string }) => {
        if (gone && m.type === "get-state") throw new Error("Could not establish connection.");
        if (m.type === "set-destination") gone = true;
        return m.type === "get-state" ? signedIn : m.type === "set-destination" ? { ok: true } : { accessToken: null };
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response('{"workspaces":[],"folders":[]}', { status: 200 })));
      try {
        await mount();
        await click("Personal / Autumn shoot"); await flush();
        await vi.waitFor(() => expect(el.textContent).toContain("Personal / Winter shoot"));
        await click("Personal / Winter shoot"); await flush();
      } finally { vi.unstubAllGlobals(); }
      expect(el.querySelector("[role=dialog]")).toBeNull();
    });
    it("signing out did not work", async () => {
      await answering(async () => ({ ok: false, error: "not-stored" }));
      await click("Settings"); await click("Sign out"); await flush();
      expect(alertText()).toBe("Could not sign out, try again");
    });
  });
  it("a state that cannot be read is not mistaken for being signed out", async () => {
    sendMock.mockImplementation(async () => ({ ok: false, error: "not-stored" }));
    await mount();
    expect(el.textContent).not.toContain("Sign in with dosya");
    expect(el.querySelector("[role=alert]")?.textContent).toContain("Save to dosya could not read what it keeps on this computer.");
  });
  it("a refused save says that it was not saved and why, and offers another try", async () => {
    const refused = { ...done, id: "4", filename: "big.png", state: "failed" as const, fileId: null, message: "File is larger than your plan allows" };
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, waiting: 0, recent: [refused] } : { ok: true }));
    await mount();
    expect(el.textContent).toContain("Not saved · File is larger than your plan allows");
    expect(el.textContent).not.toContain("retrying");
    await click("Retry now");
    expect(sendMock).toHaveBeenCalledWith({ type: "retry", itemId: "4" });
  });
  it("a save that waits for its next try still says so", async () => {
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? signedIn : { ok: true }));
    await mount();
    expect(el.textContent).toContain("Waiting for network · retrying");
    expect(el.textContent).not.toContain("Not saved");
  });
  it("a refused save explains the short codes of the capture in words", async () => {
    const row = (id: string, message: string) => ({ ...done, id, state: "failed" as const, fileId: null, message });
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? { ...signedIn, recent: [row("5", "blocked"), row("6", "too-large")] } : { ok: true }));
    await mount();
    expect(el.textContent).toContain("Not saved · This site blocks saving");
    expect(el.textContent).toContain("Not saved · Larger than 50 MB");
  });
  it("a blocked image shows the permission banner; Allow requests the origin and retries that row", async () => {
    await fakeBrowser.storage.local.set({ blockedOrigins: ["https://cdn.x.com/*"] });
    fakeBrowser.permissions.request = vi.fn(async () => true);
    const blocked: PopupState["recent"][number] = { ...done, id: "3", state: "failed", message: "blocked", imageUrl: "https://cdn.x.com/a.jpg", filename: "a.jpg" };
    const stateWithBlocked: PopupState = { ...signedIn, recent: [blocked, ...signedIn.recent] };
    sendMock.mockImplementation(async (m: { type: string }) => (m.type === "get-state" ? stateWithBlocked : { ok: true }));
    await mount();
    await flush();
    expect(el.textContent).toContain("cdn.x.com");
    await click("Allow");
    await flush();
    expect(fakeBrowser.permissions.request).toHaveBeenCalledTimes(1);
    expect(fakeBrowser.permissions.request).toHaveBeenCalledWith({ origins: ["https://cdn.x.com/*"] });
    expect(sendMock).toHaveBeenCalledWith({ type: "retry", itemId: "3" });
  });
});
