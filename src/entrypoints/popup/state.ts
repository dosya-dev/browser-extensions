import { useEffect, useState, useCallback, useRef } from "react";
import { browser } from "wxt/browser";
import { send, type PopupState } from "../../lib/messages";
import { createClient } from "../../lib/api/client";
import { listWorkspaces, listFolders, createFolder as createFolderRoute, type Workspace, type Folder } from "../../lib/api/routes";

export const popupClient = createClient({
  get: async () => (await send({ type: "get-token" })).accessToken,
  refresh: async () => (await send({ type: "token-expired" })).accessToken,
});

export function usePopupState() {
  const [state, setState] = useState<PopupState | null>(null);
  const reload = useCallback(async () => { setState(await send({ type: "get-state" })); }, []);
  useEffect(() => { void reload(); const t = setInterval(() => { void reload(); }, 2000); return () => clearInterval(t); }, [reload]);
  return { state, reload };
}

/** A list this old is still worth showing until the new one is there. */
const FOLDERS_SHOWN_MS = 60 * 60_000;

export interface UseFolders {
  workspaces: Workspace[];
  folders: Folder[];
  loading: boolean;
  createFolder(workspaceId: string, parentId: string | null, name: string): Promise<Folder>;
}

/** The popup's folder picker: one workspace list plus each workspace's folders. The ones it knew
 *  last time are there at once, and dosya is always asked for the ones there are now. */
export function useFolders(workspaceId: string | null): UseFolders {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => { listWorkspaces(popupClient).then(setWorkspaces, () => undefined); }, []);

  /** Counts up with every load: an answer that was overtaken is neither shown nor kept. */
  const round = useRef(0);
  const loadFolders = useCallback(async (id: string) => {
    const mine = ++round.current;
    const key = `folders:${id}`;
    setLoading(true);
    try {
      const stored = (await browser.storage.local.get(key)) as Record<string, { folders: Folder[]; cachedAt: number } | undefined>;
      const cached = stored[key];
      if (mine !== round.current) return;
      setFolders(cached && Date.now() - cached.cachedAt < FOLDERS_SHOWN_MS ? cached.folders : []);
      const list = await listFolders(popupClient, id);
      if (mine !== round.current) return;
      setFolders(list);
      await browser.storage.local.set({ [key]: { folders: list, cachedAt: Date.now() } });
    } catch {
      // No answer: what is shown stays.
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!workspaceId) { setFolders([]); return; }
    void loadFolders(workspaceId);
  }, [workspaceId, loadFolders]);

  const create = useCallback(async (wsId: string, parentId: string | null, name: string) => {
    const folder = await createFolderRoute(popupClient, wsId, parentId, name);
    await browser.storage.local.remove(`folders:${wsId}`);
    if (wsId === workspaceId) void loadFolders(wsId);
    return folder;
  }, [workspaceId, loadFolders]);

  return { workspaces, folders, loading, createFolder: create };
}
