import { describe, it, expect } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { forgetAccount, isOwner, isSomeoneElse, loadTokens, replaceTokens, saveTokens, signInAs } from "./auth-store";
const user = { id: "u", email: "e", name: "n" };
const pair = { accessToken: "a", refreshToken: "r", user };

describe("auth store", () => {
  it("keeps the pair in IndexedDB and nowhere else, so that one step removes it", async () => {
    await saveTokens({ accessToken: "dosm_a", refreshToken: "dosr_r", user: { id: "u", email: "e", name: "n" } });
    expect(await loadTokens()).toEqual({ accessToken: "dosm_a", refreshToken: "dosr_r", user: { id: "u", email: "e", name: "n" } });
    expect(await fakeBrowser.storage.session.get(null)).toEqual({});
    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });
  it("replaces or removes only the pair that was sent", async () => {
    await saveTokens(pair);
    expect(await replaceTokens(pair, { accessToken: "a1", refreshToken: "r1" })).toBe(true);
    expect(await loadTokens()).toEqual({ accessToken: "a1", refreshToken: "r1", user });
    expect(await replaceTokens(pair, { accessToken: "a2", refreshToken: "r2" })).toBe(false);
    expect(await replaceTokens(pair, null)).toBe(false);
    expect(await loadTokens()).toEqual({ accessToken: "a1", refreshToken: "r1", user });
    expect(await replaceTokens({ ...pair, refreshToken: "r1" }, null)).toBe(true);
    expect(await loadTokens()).toBeNull();
    expect(await replaceTokens(pair, { accessToken: "a3", refreshToken: "r3" }), "nobody is signed in").toBe(false);
    expect(await loadTokens()).toBeNull();
  });
  it("knows whose things are here: the person signed in, the last one after an ended session, nobody after a sign-out", async () => {
    const other = { ...user, id: "v" };
    const seen = async () => ({ u: await isOwner("u"), v: await isOwner("v"), uIsNew: await isSomeoneElse(user), vIsNew: await isSomeoneElse(other) });
    expect(await seen(), "never signed in, or ended by an older version").toEqual({ u: false, v: false, uIsNew: false, vIsNew: false });
    await signInAs(pair);
    expect(await seen()).toEqual({ u: true, v: false, uIsNew: false, vIsNew: true });
    await replaceTokens(pair, null);
    expect(await seen(), "ended by the server").toEqual({ u: true, v: false, uIsNew: false, vIsNew: true });
    await signInAs({ ...pair, user: other });
    expect(await seen()).toEqual({ u: false, v: true, uIsNew: true, vIsNew: false });
    expect(await forgetAccount()).toBe("r");
    expect(await seen(), "signed out").toEqual({ u: false, v: false, uIsNew: true, vIsNew: true });
    expect(await forgetAccount(), "a second sign-out has nothing to tell the server").toBeNull();
  });
  it("a sign-in without a known id clears nothing", async () => {
    await saveTokens(pair);
    expect(await isSomeoneElse({ id: undefined as unknown as string, email: "e", name: "n" })).toBe(false);
  });
});
