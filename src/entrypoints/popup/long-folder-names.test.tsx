// A folder name may have 255 characters, and the popup is 360 pixels wide.
// jsdom has no layout, so these assert the classes that keep such a name in
// its row. The tooltip has the whole name.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Destination, SaveItem } from "../../lib/messages";
vi.mock("./state", () => ({
  useFolders: () => ({ workspaces: [{ id: "ws", name: "Personal" }], folders: [{ id: "fo", name: "n".repeat(255), parentId: null }], createFolder: vi.fn() }),
}));
import { rememberFolder } from "../../lib/store/prefs";
import FolderPicker from "./components/FolderPicker";
import DestinationRow from "./components/DestinationRow";
import RecentSaves from "./components/RecentSaves";

const LONG = "n".repeat(255);
const destination: Destination = { workspaceId: "ws", workspaceName: "Personal", folderId: "fo", folderName: LONG };
const saved: SaveItem = { id: "1", filename: "photo.jpg", state: "done", kind: "image", sourceUrl: "https://u", sourceTitle: "U", workspaceId: "ws", folderId: "fo", folderName: LONG, sha256: "", bytes: 10, createdAt: Date.now() - 1000, updatedAt: Date.now(), fileId: "file_1", message: null, attempts: 0, nextAttemptAt: 0 };

let root: Root; let el: HTMLDivElement;
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el); });
afterEach(() => { act(() => root.unmount()); el.remove(); });
const render = async (node: ReactNode) => { await act(async () => { root.render(node); }); };
/** The innermost elements that show the long name. */
const named = () => [...el.querySelectorAll("span")].filter((s) => s.childElementCount === 0 && s.textContent?.includes(LONG));
const expectLinesAtMost = (s: Element, lines: 2 | 4) => {
  expect([...s.classList]).toEqual(expect.arrayContaining([`line-clamp-${lines}`, "break-words"]));
};

describe("a folder name of 255 characters in the popup", () => {
  it("has two lines at most in the folder list and among the recent folders, and the icon keeps its size", async () => {
    await rememberFolder(destination);
    await render(<FolderPicker destination={destination} onChoose={() => {}} onClose={() => {}} />);
    // The recent folders come from the extension's own store, after the first paint.
    await vi.waitFor(async () => { await act(async () => {}); expect(named()).toHaveLength(2); });
    for (const s of named()) {
      expectLinesAtMost(s, 2);
      expect(s.getAttribute("title")).toBe(s.textContent);
      expect(s.closest("button")!.querySelector("svg")!.classList.contains("shrink-0")).toBe(true);
    }
  });
  it("does not push the arrow out of the row that says where a save goes", async () => {
    await render(<DestinationRow destination={destination} onOpen={() => {}} />);
    expect(el.querySelector("button")!.classList.contains("min-w-0")).toBe(true);
    expect(named()).toHaveLength(1);
    expect([...named()[0]!.classList]).toEqual(expect.arrayContaining(["whitespace-nowrap", "overflow-hidden", "text-ellipsis"]));
    expect(named()[0]!.getAttribute("title")).toBe(`Personal / ${LONG}`);
  });
  it("has four lines at most under a saved file: a name of 100 characters and its time still fit", async () => {
    await render(<RecentSaves items={[saved]} onCopyLink={() => {}} onRetry={() => {}} />);
    expect(named()).toHaveLength(1);
    expectLinesAtMost(named()[0]!, 4);
    expect(named()[0]!.getAttribute("title")).toBe(LONG);
  });
});
