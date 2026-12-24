import { listByState, markTold } from "../store/items";
import { reason } from "../background/reasons";

/** This many refusals in a row get a notice of their own. More become one summary. */
const ONE_BY_ONE = 3;
/** How long it stays quiet after a summary. What is refused meanwhile is told afterwards. */
export const QUIET_MS = 10 * 60_000;

/** Page titles make long names, and a notice has to hold the reason as well. The end stays,
 *  because that is where a screenshot has its date. */
function shortName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 60 ? `${chars.slice(0, 35).join("")}…${chars.slice(-24).join("")}` : name;
}

/**
 * Tells the person about refused saves, once each.
 *
 * What is still to be told stands in the rows, so a background that the browser stopped
 * before it could speak does it at its next start. The notice comes first and the mark after
 * it: stopped between the two, the same notice is put up again in the place of the first,
 * and that is better than a refusal nobody hears of.
 */
export function createTeller(deps: { notify(title: string, message: string, id: string): Promise<void>; now?: () => number }) {
  const now = deps.now ?? (() => Date.now());
  async function run(): Promise<void> {
    const refused = await listByState("failed");
    const untold = refused.filter((i) => i.toldAt === 0);
    if (!untold.length) return;
    // Math.abs: a clock that was set back must not keep the next ones quiet until it has caught up.
    const lately = refused.filter((i) => i.toldAt && Math.abs(now() - i.toldAt) < QUIET_MS).length;
    if (lately > ONE_BY_ONE) return; // the last word was a summary, the alarm asks again
    if (lately + untold.length > ONE_BY_ONE) {
      await deps.notify("Could not save", `${lately + untold.length} files were not saved. Open Save to dosya to see why.`, "not-saved");
      await markTold(untold.map((i) => i.id), now());
      return;
    }
    for (const i of untold) {
      const name = shortName(i.filename);
      await deps.notify("Could not save", i.message ? `${name}: ${reason(i.message)}` : name, `not-saved:${i.id}`);
      await markTold([i.id], now());
    }
  }
  // One after the other: two runs side by side would both find the same rows untold. One that has
  // not begun yet will see every row there is, so nobody has to line up behind it.
  let last: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | null = null;
  const begin = () => { waiting = null; return run(); };
  return (): Promise<void> => (waiting ??= last = last.then(begin, begin));
}
