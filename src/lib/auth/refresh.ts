import { API_BASE } from "../config";
import { loadTokens, replaceTokens } from "../store/auth-store";
/** `onEnded` runs once for every session that the server has ended, whoever asked for the renewal. */
export function createRefresher(base = API_BASE, on: { onEnded?: () => void } = {}) {
  let inflight: Promise<string | null> | null = null;
  async function run(): Promise<string | null> {
    const cur = await loadTokens();
    if (!cur) return null;
    let res: Response;
    try {
      res = await fetch(`${base}/api/auth/mobile/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: cur.refreshToken }) });
    } catch { return cur.accessToken; }
    if (!res.ok && res.status !== 401) return cur.accessToken;
    const body = res.ok ? ((await res.json()) as { access_token: string; refresh_token: string }) : null;
    if (await replaceTokens(cur, body && { accessToken: body.access_token, refreshToken: body.refresh_token })) {
      if (!body) on.onEnded?.();
      return body?.access_token ?? null;
    }
    // Signed out, or in again, while the server was asked. A newer sign-in of the same person
    // serves whoever is waiting here, another person's does not.
    const now = await loadTokens();
    return now?.user.id === cur.user.id ? now.accessToken : null;
  }
  return { refresh(): Promise<string | null> { if (!inflight) inflight = run().finally(() => { inflight = null; }); return inflight; } };
}
