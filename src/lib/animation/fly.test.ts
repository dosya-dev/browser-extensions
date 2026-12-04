// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { flySaveToCorner, FLY_MS, MARKER } from "./fly";

const tile = () => document.querySelector(`[${MARKER}]`) as HTMLElement | null;

afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

describe("the save flight", () => {
  it("draws a tile in the middle, then moves it to the top right and clears up", () => {
    vi.useFakeTimers();
    flySaveToCorner(document, { width: 1000, height: 600 });
    const el = tile()!;
    expect(el, "tile").toBeTruthy();
    expect(el.style.left).toBe("420px");
    expect(el.style.top).toBe("244px");
    // 1000 - 44 - (420 + 80) = 456 across; 34 - (244 + 56) = -266 up.
    vi.advanceTimersByTime(25);
    expect(el.style.transform).toBe("translate(456px, -266px) scale(0.1)");
    vi.advanceTimersByTime(FLY_MS + 200);
    expect(tile()).toBeNull();
  });

  // Strix 2026-12-01: the tile lives in the host page's DOM, where any page
  // script can read it. A capture preview put there (a screenshot of another
  // part of the page, an image the page cannot fetch) was readable by the page.
  it("never puts the capture into the page, even when a caller still passes a preview", () => {
    vi.useFakeTimers();
    const preview = "data:image/jpeg;base64,AQID";
    flySaveToCorner(document, { thumb: preview, width: 1000, height: 600 } as never);
    const el = tile()!;
    expect(el.getAttribute("style")).toContain("linear-gradient");
    expect(el.getAttribute("style")).not.toContain("background-image");
    expect(document.documentElement.outerHTML).not.toContain(preview);
    expect(document.documentElement.outerHTML).not.toContain("data:");
    vi.advanceTimersByTime(FLY_MS + 200);
  });

  it("draws nothing at all when the reader asked for less motion", () => {
    expect(flySaveToCorner(document, { reduceMotion: true, width: 1000, height: 600 })).toBeNull();
    expect(tile()).toBeNull();
  });

  it("replaces a flight already in the air instead of stacking them", () => {
    vi.useFakeTimers();
    flySaveToCorner(document, { width: 1000, height: 600 });
    flySaveToCorner(document, { width: 1000, height: 600 });
    expect(document.querySelectorAll(`[${MARKER}]`).length).toBe(1);
    vi.advanceTimersByTime(FLY_MS + 200);
  });

  it("can be ended early, and ending it twice is harmless", () => {
    vi.useFakeTimers();
    const stop = flySaveToCorner(document, { width: 1000, height: 600 })!;
    stop();
    expect(tile()).toBeNull();
    expect(() => stop()).not.toThrow();
  });
});
