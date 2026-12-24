import { API_BASE } from "../config";
export interface TokenProvider { get(): Promise<string | null>; refresh(): Promise<string | null> }
export class ApiError extends Error {
  constructor(public status: number, public body: string, public retryAfterS: number | null = null) { super(`API ${status}`); }
  /** No usable answer (status 0) or a server error: the request may have been carried out all the same. */
  get outcomeUnknown(): boolean { return this.status === 0 || this.status >= 500; }
}
const RETRY_WAITS_MS = [1000, 2000, 4000];
/** Where the server's database stood when it answered. Sent back, it keeps a read right after a
 *  write from being answered by a copy of the database that has not seen the write yet. */
const BOOKMARK = "X-D1-Bookmark";
/** Methods that change nothing more when the same request arrives a second time. */
const REPEATABLE = new Set(["GET", "HEAD", "PUT"]);
export interface RequestOptions extends RequestInit {
  /** For a POST the server answers the same way twice. Any other POST is sent once: when its
   *  answer goes missing the work may be done, and a second request would do it again. */
  replay?: boolean;
}
export function createClient(provider: TokenProvider, base = API_BASE, deps: { sleep?: (ms: number) => Promise<void> } = {}) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let bookmark: string | null = null;
  async function once(path: string, init: RequestInit, token: string | null): Promise<Response> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (bookmark) headers[BOOKMARK] = bookmark;
    const res = await fetch(`${base}${path}`, { ...init, headers });
    // They sort by age, and answers can overtake each other: only ever go forward.
    const seen = res.headers.get(BOOKMARK);
    if (seen && (!bookmark || seen > bookmark)) bookmark = seen;
    return res;
  }
  async function doFetch(path: string, { replay, ...init }: RequestOptions = {}): Promise<Response> {
    const waits = replay || REPEATABLE.has((init.method ?? "GET").toUpperCase()) ? RETRY_WAITS_MS : [];
    let token = await provider.get();
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try { res = await once(path, init, token); }
      catch (err) { if (attempt < waits.length && !init.signal?.aborted) { await sleep(waits[attempt]!); continue; } throw new ApiError(0, String(err)); }
      // A 401 was refused before anything was done, so every method may go again with a new token.
      if (res.status === 401 && !refreshed) { refreshed = true; token = await provider.refresh(); if (token) continue; }
      if (res.status === 503 && attempt < waits.length) { await sleep(waits[attempt]!); continue; }
      if (res.ok) return res;
      const ra = res.headers.get("Retry-After");
      // A body that breaks off must not hide the status that came before it.
      throw new ApiError(res.status, await res.text().catch(() => ""), ra ? Number(ra) : null);
    }
  }
  return {
    fetch: doFetch,
    async json<T>(path: string, init: RequestOptions = {}): Promise<T> {
      const res = await doFetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
      try { return (await res.json()) as T; }
      catch (err) { throw new ApiError(0, String(err)); } // cut off or not JSON: as good as no answer
    },
  };
}
export type Client = ReturnType<typeof createClient>;
