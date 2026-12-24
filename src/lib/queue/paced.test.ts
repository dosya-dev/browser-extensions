import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paced } from "./paced";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("leaves a second between two notices, and none is lost when one of them fails", async () => {
  const at: [string, number][] = [];
  const show = paced(async (name: string) => { at.push([name, Date.now()]); if (name === "b") throw new Error("no service"); }, 1000);
  const t0 = Date.now();
  const all = Promise.allSettled([show("a"), show("b"), show("c")]);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await all).map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(at).toEqual([["a", t0], ["b", t0 + 1000], ["c", t0 + 2000]]);
  await show("d");
  expect(at.at(-1), "one that comes later does not wait").toEqual(["d", t0 + 5000]);
});
