// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import ShareDialog from "./ShareDialog";
import type { SaveItem } from "../../../lib/messages";
import { LINK_UNCONFIRMED } from "../../../lib/api/routes";
import { createClient } from "../../../lib/api/client";
import { createHandlers } from "../../../lib/background/handlers";
import { putItem } from "../../../lib/store/items";

const sendMock = vi.fn();
vi.mock("../../../lib/messages", () => ({ send: (m: unknown) => sendMock(m) }));

const item = { id: "1", filename: "a.jpg", bytes: 1000, state: "done", kind: "image", fileId: "f1" } as unknown as SaveItem;

async function render() {
  const el = document.createElement("div"); document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<ShareDialog item={item} onClose={() => {}} />); });
  return el;
}
const click = async (el: HTMLElement, name: string) => {
  const b = Array.from(el.querySelectorAll("button")).find((x) => x.textContent?.includes(name))!;
  await act(async () => { b.click(); await new Promise((r) => setTimeout(r, 0)); });
};

describe("share dialog", () => {
  beforeEach(() => { sendMock.mockReset(); document.body.innerHTML = ""; });

  it("copies through writeText where ClipboardItem is missing and says Copied", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    sendMock.mockResolvedValue({ url: "https://dosya.dev/s/abc" });
    const el = await render();
    await click(el, "Copy link");
    expect(writeText).toHaveBeenCalledWith("https://dosya.dev/s/abc");
    expect(el.textContent).toContain("Copied");
  });

  it("offers a Copy button that succeeds on a fresh click after Safari refused the first", async () => {
    // The first attempt is refused because the link had to be fetched first and
    // Safari treats that click's permission as spent. The second click has the
    // link already, so it is allowed.
    const writeText = vi.fn<(t: string) => Promise<void>>(async () => { throw new Error("NotAllowedError"); });
    Object.assign(navigator, { clipboard: { writeText } });
    sendMock.mockResolvedValue({ url: "https://dosya.dev/s/abc" });
    const el = await render();
    await click(el, "Copy link");
    expect((el.querySelector("input[aria-label='Share link']") as HTMLInputElement).value).toBe("https://dosya.dev/s/abc");
    writeText.mockImplementation(async () => {});
    await click(el, "Copy");
    expect(writeText).toHaveBeenLastCalledWith("https://dosya.dev/s/abc");
    expect(el.textContent).toContain("Copied");
  });

  it("shows the link for a manual copy when the browser refuses the clipboard", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error("not allowed"); }) } });
    sendMock.mockResolvedValue({ url: "https://dosya.dev/s/abc" });
    const el = await render();
    await click(el, "Copy link");
    expect(el.querySelector("[role=alert]")?.textContent).toContain("would not let that click reach the clipboard");
    expect((el.querySelector("input[aria-label='Share link']") as HTMLInputElement).value).toBe("https://dosya.dev/s/abc");
  });

  it("disables the button and shows the spinner while the link is being made, and ignores a second click", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    let resolve!: (v: { url: string }) => void;
    sendMock.mockImplementation(() => new Promise<{ url: string }>((r) => { resolve = r; }));
    const el = await render();
    const btn = Array.from(el.querySelectorAll("button")).find((x) => x.textContent?.includes("Copy link"))!;
    await act(async () => { btn.click(); });
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain("Creating link");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    await act(async () => { btn.click(); });
    expect(sendMock).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ url: "https://dosya.dev/s/abc" }); await new Promise((r) => setTimeout(r, 0)); });
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("Copied");
  });

  const linksInOrder = () => { let n = 0; sendMock.mockImplementation(async () => ({ url: `https://dosya.dev/s/link${++n}` })); };
  const alertText = (el: HTMLElement) => el.querySelector("[role=alert]")?.textContent ?? "";
  const manualField = (el: HTMLElement) => el.querySelector("input[aria-label='Share link']") as HTMLInputElement | null;
  const UNCONFIRMED_TEXT = "We could not confirm the link. Check Shared in dosya before you try again.";

  it("a second click with the same expiry copies the link that was just made and makes no new one", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    linksInOrder();
    const el = await render();
    await click(el, "Copy link");
    await click(el, "Copied");
    await click(el, "Copied");
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls).toEqual([["https://dosya.dev/s/link1"], ["https://dosya.dev/s/link1"], ["https://dosya.dev/s/link1"]]);
    expect(el.textContent).toContain("Copied");
  });

  it("another expiry gets a link of its own, and going back copies the first one again", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    linksInOrder();
    const el = await render();
    await click(el, "Copy link");
    await click(el, "30 days");
    expect(el.textContent).not.toContain("Copied"); // the link that was copied has another expiry
    await click(el, "Copy link");
    await click(el, "Never");
    await click(el, "Copy link");
    await click(el, "7 days");
    await click(el, "Copy link");
    expect(sendMock.mock.calls.map(([m]) => m.expiresDays)).toEqual([7, 30, null]);
    expect(writeText.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["https://dosya.dev/s/link1", "https://dosya.dev/s/link2", "https://dosya.dev/s/link3", "https://dosya.dev/s/link1"]);
  });

  it("keeps the expiry while the link is being made, so that the link in the clipboard has the expiry shown", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    let resolve!: (v: { url: string }) => void;
    sendMock.mockImplementationOnce(() => new Promise<{ url: string }>((r) => { resolve = r; }));
    const el = await render();
    const expiry = () => Array.from(el.querySelectorAll<HTMLButtonElement>("[aria-pressed]")).map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? " chosen" : ""}${b.disabled ? " disabled" : ""}`);
    await click(el, "Never");
    await click(el, "Copy link");
    await click(el, "7 days");
    expect(expiry()).toEqual(["7 days disabled", "30 days disabled", "Never chosen disabled"]);
    await act(async () => { resolve({ url: "https://dosya.dev/s/never" }); await new Promise((r) => setTimeout(r, 0)); });
    expect(writeText).toHaveBeenCalledWith("https://dosya.dev/s/never");
    expect(el.textContent).toContain("Copied");
    expect(expiry()).toEqual(["7 days", "30 days", "Never chosen"]);
  });

  it("never copies the link of one file for another", async () => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    linksInOrder();
    const el = document.createElement("div"); document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => { root.render(<ShareDialog item={item} onClose={() => {}} />); });
    await click(el, "Copy link");
    await act(async () => { root.render(<ShareDialog item={{ ...item, id: "2", filename: "b.jpg" }} onClose={() => {}} />); });
    await click(el, "Copy link");
    expect(sendMock.mock.calls.map(([m]) => m.itemId)).toEqual(["1", "2"]);
    expect(writeText).toHaveBeenLastCalledWith("https://dosya.dev/s/link2");
  });

  it("puts the manual link away when another expiry is chosen", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error("not allowed"); }) } });
    linksInOrder();
    const el = await render();
    await click(el, "Copy link");
    expect(manualField(el)?.value).toBe("https://dosya.dev/s/link1");
    await click(el, "30 days");
    expect(manualField(el)).toBeNull();
    expect(alertText(el)).toBe("");
    sendMock.mockResolvedValue({ ok: false });
    await click(el, "Copy link");
    expect(alertText(el)).toBe("Could not create a link");
    expect(manualField(el)).toBeNull(); // not the 7 day link beside the 30 day failure
  });

  it.each([
    ["the server gave no usable answer", () => Promise.resolve({ ok: false, error: `Error: ${LINK_UNCONFIRMED}` })],
    ["the background went away while it waited", () => Promise.reject(new Error("The message port closed before a response was received."))],
    ["nothing came back at all", () => Promise.resolve(undefined)],
  ])("says that the link is not confirmed and where to look when %s, and does not remember it", async (_when, reply) => {
    const writeText = vi.fn(async () => {}); Object.assign(navigator, { clipboard: { writeText } });
    sendMock.mockImplementationOnce(reply);
    const el = await render();
    await click(el, "Copy link");
    expect(alertText(el)).toBe(UNCONFIRMED_TEXT);
    expect(manualField(el)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(sendMock).toHaveBeenCalledTimes(1);
    sendMock.mockResolvedValue({ url: "https://dosya.dev/s/abc" });
    await click(el, "Copy link");
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(alertText(el)).toBe("");
    expect(writeText).toHaveBeenLastCalledWith("https://dosya.dev/s/abc");
  });

  it.each([
    [{ ok: false }, "Could not create a link"],
    [{ ok: false, error: `Error: ${LINK_UNCONFIRMED}` }, UNCONFIRMED_TEXT],
  ])("gives the reason of the request, not of the clipboard, where the clipboard takes a promise (%o)", async (reply, text) => {
    // Chrome and Safari reject the write with an error of their own when the promised text fails.
    vi.stubGlobal("ClipboardItem", class { constructor(public data: Record<string, Promise<Blob>>) {} });
    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => { try { await items[0].data["text/plain"]; } catch { throw new Error("Promises to Blobs were rejected"); } });
    Object.assign(navigator, { clipboard: { write, writeText: vi.fn() } });
    try {
      sendMock.mockResolvedValue(reply);
      const el = await render();
      await click(el, "Copy link");
      expect(write).toHaveBeenCalledTimes(1);
      expect(alertText(el)).toBe(text);
    } finally { vi.unstubAllGlobals(); }
  });

  it("says so when the link could not be created", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    sendMock.mockResolvedValue({ ok: false });
    const el = await render();
    await click(el, "Copy link");
    expect(el.querySelector("[role=alert]")?.textContent).toContain("Could not create a link");
    expect(el.querySelector("input[aria-label='Share link']")).toBeNull();
  });
});

/** The dialog, the background's handlers and the real client, against a server that stores
 *  the link first and then answers as told. */
describe("share dialog, from the click to the server", () => {
  const link = () => new Response(JSON.stringify({ ok: true, link: { url: "https://dosya.dev/s/abc" } }), { status: 201 });
  async function open(answers: Array<() => Response>) {
    let stored = 0;
    vi.stubGlobal("fetch", vi.fn(async () => { stored++; return (answers.shift() ?? link)(); }));
    const client = createClient({ get: async () => "t", refresh: async () => "t" }, "https://api.test", { sleep: async () => {} });
    await putItem({ ...item, sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", createdAt: 1, updatedAt: 1, message: null, attempts: 0, nextAttemptAt: 0 });
    const handlers = createHandlers({ client, now: () => 1_000_000 } as unknown as Parameters<typeof createHandlers>[0]);
    // The background answers a handler that throws in this form.
    sendMock.mockImplementation((m) => handlers.handle(m).then((r) => r, (e) => ({ ok: false, error: String(e) })));
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    return { el: await render(), stored: () => stored };
  }
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

  beforeEach(() => { sendMock.mockReset(); document.body.innerHTML = ""; });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("two clicks on the same expiry leave one link on the server", async () => {
    const { el, stored } = await open([]);
    await click(el, "Copy link"); await settle();
    await click(el, "Copied"); await settle();
    expect(stored()).toBe(1);
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the answer is lost", () => { throw new TypeError("net"); }],
    ["a 503 comes back after the link was stored", () => new Response("{}", { status: 503 })],
  ])("one click leaves one link when %s, and the dialog says where to look", async (_when, answer) => {
    const { el, stored } = await open([answer]);
    await click(el, "Copy link"); await settle();
    expect(stored()).toBe(1);
    expect(el.querySelector("[role=alert]")?.textContent).toBe("We could not confirm the link. Check Shared in dosya before you try again.");
  });

  it("a refusal stays a plain failure", async () => {
    const { el } = await open([() => new Response('{"ok":false,"error":"no"}', { status: 403 })]);
    await click(el, "Copy link"); await settle();
    expect(el.querySelector("[role=alert]")?.textContent).toBe("Could not create a link");
  });
});

/** The popup closes with any click beside it, and Cancel closes the dialog. Either way everything
 *  the dialog knew is gone, which is what taking it off the page stands for here. */
describe("share dialog, closed and opened again", () => {
  const UNCONFIRMED_TEXT = "We could not confirm the link. Check Shared in dosya before you try again.";
  const made: Array<{ id: string; url: string }> = [];
  let copied: string[] = [];
  /** Runs once a link is stored and before its answer goes out. */
  let answer: () => Promise<unknown> = async () => {};

  beforeEach(async () => {
    sendMock.mockReset(); document.body.innerHTML = "";
    made.length = 0; copied = []; answer = async () => {};
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit = {}) => {
      if (init.method !== "POST") return new Response(JSON.stringify({ ok: true, links: made }));
      const link = { id: `link_${made.length + 1}`, url: `https://dosya.dev/s/link${made.length + 1}` };
      made.push(link);
      await answer();
      return new Response(JSON.stringify({ ok: true, link }), { status: 201 });
    }));
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async (t: string) => { copied.push(t); }) } });
    await putItem({ ...item, sourceUrl: "", sourceTitle: "", workspaceId: "ws", folderId: null, sha256: "", createdAt: 1, updatedAt: 1, message: null, attempts: 0, nextAttemptAt: 0 });
    const client = createClient({ get: async () => "t", refresh: async () => "t" }, "https://api.test", { sleep: async () => {} });
    const handlers = createHandlers({ client, now: () => 1_000_000 } as unknown as Parameters<typeof createHandlers>[0]);
    sendMock.mockImplementation((m) => handlers.handle(m).then((r) => r, (e) => ({ ok: false, error: String(e) })));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function open() {
    const el = document.createElement("div"); document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => { root.render(<ShareDialog item={item} onClose={() => {}} />); });
    return { el, close: () => act(async () => { root.unmount(); }) };
  }
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const alertText = (el: HTMLElement) => el.querySelector("[role=alert]")?.textContent ?? "";

  it("copies the link that was made before and makes no second one", async () => {
    const first = await open();
    await click(first.el, "Copy link"); await settle();
    expect(first.el.textContent).toContain("Copied");
    await first.close();
    const second = await open();
    await click(second.el, "Copy link"); await settle();
    expect(second.el.textContent).toContain("Copied");
    expect(copied).toEqual(["https://dosya.dev/s/link1", "https://dosya.dev/s/link1"]);
    expect(made).toHaveLength(1);
  });

  it("waits for the link that is still being made and makes no second one", async () => {
    let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
    answer = () => gate;
    const first = await open();
    await click(first.el, "Copy link"); await first.close();
    const second = await open();
    await click(second.el, "Copy link");
    expect(second.el.textContent).toContain("Creating link");
    go(); await settle();
    expect(second.el.textContent).toContain("Copied");
    expect(copied.at(-1)).toBe("https://dosya.dev/s/link1");
    expect(made).toHaveLength(1);
  });

  it("says that a link may exist whose answer got lost while it was closed, and makes another when asked again", async () => {
    let lose!: () => void; const gate = new Promise<void>((_, reject) => { lose = () => reject(new TypeError("net")); });
    answer = () => gate;
    const first = await open();
    await click(first.el, "Copy link"); await first.close();
    lose(); await settle();
    answer = async () => {};
    const second = await open();
    await click(second.el, "Copy link"); await settle();
    expect(alertText(second.el)).toBe(UNCONFIRMED_TEXT);
    expect(made).toHaveLength(1);
    await click(second.el, "Copy link"); await settle();
    expect(alertText(second.el)).toBe("");
    expect(copied).toEqual(["https://dosya.dev/s/link2"]);
  });

  it("does not say it twice to somebody who has just read it", async () => {
    answer = async () => { throw new TypeError("net"); };
    const { el } = await open();
    await click(el, "Copy link"); await settle();
    expect(alertText(el)).toBe(UNCONFIRMED_TEXT);
    answer = async () => {};
    await click(el, "Copy link"); await settle();
    expect(alertText(el)).toBe("");
    expect(copied).toEqual(["https://dosya.dev/s/link2"]);
  });
});
