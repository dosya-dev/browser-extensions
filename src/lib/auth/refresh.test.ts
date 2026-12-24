// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createRefresher } from "./refresh";
import { signOut } from "./sign-in";
import { saveTokens, loadTokens } from "../store/auth-store";
const user = { id: "u", email: "e", name: "n" };
/** A renewal that is under way until the test lets the server answer. */
function pendingAnswer() {
  let answer!: (r: Response) => void;
  const asked = vi.fn(() => new Promise<Response>((r) => { answer = r; }));
  vi.stubGlobal("fetch", asked);
  return { asked, answer: (status: number, body = '{"ok":true,"access_token":"a1","refresh_token":"r1"}') => answer(new Response(body, { status })) };
}
const server = { fetch: vi.fn(async () => new Response("{}")), json: vi.fn() } as unknown as Parameters<typeof signOut>[0];

afterEach(() => { vi.unstubAllGlobals(); });

describe("refresher", () => {
  it("rotates the pair once for concurrent callers", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response('{"ok":true,"access_token":"a1","refresh_token":"r1"}', { status: 200 })); vi.stubGlobal("fetch", f);
    const r = createRefresher("https://api.test");
    const [x, y] = await Promise.all([r.refresh(), r.refresh()]);
    expect(x).toBe("a1"); expect(y).toBe("a1"); expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ refresh_token: "r0" });
    expect((f.mock.calls[0][1] as RequestInit).headers).not.toHaveProperty("Authorization");
    expect((await loadTokens())?.refreshToken).toBe("r1");
  });
  it("a 401 clears the tokens and returns null", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    expect(await createRefresher("https://api.test").refresh()).toBeNull();
    expect(await loadTokens()).toBeNull();
  });
  it("an answer that arrives after signing out writes nothing back, and is not handed out", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    const s = pendingAnswer();
    const token = createRefresher("https://api.test").refresh();
    await vi.waitFor(() => expect(s.asked).toHaveBeenCalled());
    await signOut(server);
    s.answer(200);
    expect(await token).toBeNull();
    expect(await loadTokens()).toBeNull();
    expect(await fakeBrowser.storage.session.get(null)).toEqual({});
  });
  it("a refusal of the old tokens leaves a newer sign-in alone", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    const s = pendingAnswer();
    const token = createRefresher("https://api.test").refresh();
    await vi.waitFor(() => expect(s.asked).toHaveBeenCalled());
    await saveTokens({ accessToken: "a9", refreshToken: "r9", user });
    s.answer(401, "{}");
    expect(await token).toBe("a9");
    expect(await loadTokens()).toEqual({ accessToken: "a9", refreshToken: "r9", user });
  });
  it("an answer for one person is not handed to another who has signed in meanwhile", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    const s = pendingAnswer();
    const token = createRefresher("https://api.test").refresh();
    await vi.waitFor(() => expect(s.asked).toHaveBeenCalled());
    const other = { accessToken: "b0", refreshToken: "s0", user: { ...user, id: "v" } };
    await saveTokens(other);
    s.answer(200);
    expect(await token).toBeNull();
    expect(await loadTokens()).toEqual(other);
  });
  it("says once that a session is over, and nothing when the person signed out", async () => {
    const onEnded = vi.fn();
    const r = createRefresher("https://api.test", { onEnded });
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await Promise.all([r.refresh(), r.refresh()]); await r.refresh();
    expect(onEnded).toHaveBeenCalledTimes(1);
    await saveTokens({ accessToken: "a2", refreshToken: "r2", user });
    const s = pendingAnswer();
    const token = r.refresh();
    await vi.waitFor(() => expect(s.asked).toHaveBeenCalled());
    await signOut(server);
    s.answer(401, "{}"); await token;
    expect(onEnded).toHaveBeenCalledTimes(1);
  });
  it("a 503 keeps the tokens and returns the current access token", async () => {
    await saveTokens({ accessToken: "a0", refreshToken: "r0", user });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    expect(await createRefresher("https://api.test").refresh()).toBe("a0");
    expect((await loadTokens())?.refreshToken).toBe("r0");
  });
});
