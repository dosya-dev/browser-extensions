import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { browser } from "wxt/browser";
import type { Destination } from "../../../lib/messages";
vi.mock("../../../lib/messages", async (orig) => ({ ...(await orig<typeof import("../../../lib/messages")>()), send: async () => ({ accessToken: "t" }) }));
import FolderPicker from "./FolderPicker";

const destination: Destination = { workspaceId: "ws", workspaceName: "Personal", folderId: null, folderName: "Personal" };
type Answer = () => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const folder = (id: string, name: string) => ({ id, name, parent_id: null });

let root: Root; let el: HTMLDivElement;
let tree: Answer; let create: Answer;
const created = vi.fn(); const onChoose = vi.fn();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  created.mockReset(); onChoose.mockReset();
  tree = () => json({ folders: [folder("a", "Autumn")] });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/workspaces")) return json({ workspaces: [{ id: "ws", name: "Personal", e2ee_mode: 0 }] });
    if (init?.method === "POST") { created(); return create(); }
    return tree();
  }));
  el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.unstubAllGlobals(); });
const open = async () => { await act(async () => { root.render(<FolderPicker destination={destination} onChoose={onChoose} onClose={() => {}} />); }); };
const seen = (words: string) => vi.waitFor(async () => { await act(async () => {}); expect(el.textContent).toContain(words); });
const button = () => el.querySelector<HTMLButtonElement>("button[aria-label='New folder']")!;
const type = async (name: string) => {
  const input = el.querySelector<HTMLInputElement>("input[placeholder='New folder here']")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name); input.dispatchEvent(new Event("input", { bubbles: true })); });
};

describe("a new folder in the picker", () => {
  it("is asked for once, however often the button is pressed", async () => {
    let answer!: (r: Response) => void;
    create = () => new Promise<Response>((r) => { answer = r; });
    await open(); await type("Winter");
    await act(async () => { button().click(); button().click(); });
    await vi.waitFor(() => expect(created).toHaveBeenCalled());
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); answer(json({ folder: folder("w", "Winter") })); });
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalledTimes(1));
    expect(onChoose.mock.calls[0]![0]).toMatchObject({ folderId: "w", folderName: "Winter" });
    expect(created).toHaveBeenCalledTimes(1);
  });
  it("says why there is none, and can be tried again", async () => {
    create = () => json({ error: "You cannot create folders here" }, 403);
    await open(); await type("Winter");
    await act(async () => { button().click(); });
    await seen("You cannot create folders here");
    expect(el.querySelector("[role=alert]")).not.toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
    create = () => json({ folder: folder("w", "Winter") });
    await act(async () => { button().click(); });
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalledTimes(1));
  });
});

describe("the list of folders", () => {
  const keep = (name: string) => browser.storage.local.set({ "folders:ws": { folders: [{ id: "a", name, parentId: null }], cachedAt: Date.now() - 60_000 } });
  it("shows at once what it knew, and then what is there now", async () => {
    let answer!: (r: Response) => void;
    tree = () => new Promise<Response>((r) => { answer = r; });
    await keep("Old name");
    await open(); await seen("Old name");
    await act(async () => { answer(json({ folders: [folder("a", "New name")] })); });
    await seen("New name");
    expect(el.textContent).not.toContain("Old name");
  });
  it("stays when dosya does not answer", async () => {
    tree = () => json({ error: "no" }, 500);
    await keep("Old name");
    await open(); await seen("Old name");
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(el.textContent).toContain("Old name");
  });
});
